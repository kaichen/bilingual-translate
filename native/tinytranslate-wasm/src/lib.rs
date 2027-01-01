// SPDX-License-Identifier: Apache-2.0
//! 单线程 worker ABI。调用方保证指针和长度配对，流先于翻译器释放。
use std::{ptr, slice, str, sync::Arc};
use tinytranslate::{SharedCore, StreamSession, TranslateOptions, Translator};

#[no_mangle]
pub extern "C" fn tinytranslate_alloc(n: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; n].into_boxed_slice()).cast()
}

#[no_mangle]
unsafe extern "C" fn tinytranslate_dealloc(p: *mut u8, n: usize) {
    if !p.is_null() {
        drop(Box::from_raw(ptr::slice_from_raw_parts_mut(p, n)));
    }
}

unsafe fn load<T>(result: Result<T, String>, err: *mut u8, cap: usize) -> *mut T {
    match result {
        Ok(value) => Box::into_raw(Box::new(value)),
        Err(reason) => {
            if !err.is_null() && cap > 0 {
                let n = reason.len().min(cap - 1);
                ptr::copy_nonoverlapping(reason.as_ptr(), err, n);
                *err.add(n) = 0;
            }
            ptr::null_mut()
        }
    }
}

unsafe fn bytes<'a>(p: *const u8, n: usize) -> &'a [u8] {
    if p.is_null() {
        &[]
    } else {
        slice::from_raw_parts(p, n)
    }
}

#[no_mangle]
unsafe extern "C" fn tinytranslate_core_load(
    p: *const u8,
    n: usize,
    err: *mut u8,
    cap: usize,
) -> *mut Arc<SharedCore> {
    load(SharedCore::from_bytes(bytes(p, n)).map(Arc::new), err, cap)
}

#[no_mangle]
unsafe extern "C" fn tinytranslate_load(
    core: *const Arc<SharedCore>,
    src: *const u8,
    a: usize,
    enc: *const u8,
    b: usize,
    tgt: *const u8,
    c: usize,
    dec: *const u8,
    d: usize,
    err: *mut u8,
    cap: usize,
) -> *mut Translator {
    let Some(core) = core.as_ref() else {
        return ptr::null_mut();
    };
    load(
        Translator::from_shared_and_bytes(
            core.clone(),
            bytes(src, a),
            bytes(enc, b),
            bytes(tgt, c),
            bytes(dec, d),
        ),
        err,
        cap,
    )
}

struct Stream {
    session: StreamSession<'static>,
    last: Vec<u8>,
}

#[no_mangle]
unsafe extern "C" fn tinytranslate_stream_new(
    tr: *const Translator,
    p: *const u8,
    n: usize,
    html: i32,
    beam: usize,
    ctrl_mask: u16,
) -> *mut Stream {
    let Some(tr) = tr.as_ref() else {
        return ptr::null_mut();
    };
    let Ok(text) = str::from_utf8(bytes(p, n)) else {
        return ptr::null_mut();
    };
    let session = tr.start_stream(
        text,
        TranslateOptions {
            is_html: html != 0,
            beam,
            ctrl_mask,
            ..Default::default()
        },
    );
    Box::into_raw(Box::new(Stream {
        session,
        last: Vec::new(),
    }))
}

#[no_mangle]
unsafe extern "C" fn tinytranslate_stream_next(s: *mut Stream) -> *const u8 {
    let Some(s) = s.as_mut() else {
        return ptr::null();
    };
    // EOS 后 worker 仍要读取上一帧，保留到 stream_free。
    let Some(text) = s.session.next_step() else {
        return ptr::null();
    };
    s.last = text.into_bytes();
    s.last.push(0);
    s.last.as_ptr()
}

/// 连续推进最多 max_steps 步解码，不触发逐词 detokenize/restore_direction。
/// 返回 >0 为推进步数，0 为完成，-1 为句柄无效，-2 为异常复读中止。
#[no_mangle]
unsafe extern "C" fn tinytranslate_stream_step_n(s: *mut Stream, max_steps: usize) -> i32 {
    let Some(s) = s.as_mut() else {
        return -1;
    };
    s.session.advance_n(max_steps)
}

/// 一次性将最终译文写入 s.last 并返回 C 字符串指针（保留至 stream_free）。
#[no_mangle]
unsafe extern "C" fn tinytranslate_stream_result(s: *mut Stream) -> *const u8 {
    let Some(s) = s.as_mut() else {
        return ptr::null();
    };
    s.last = s.session.current_text().into_bytes();
    s.last.push(0);
    s.last.as_ptr()
}

#[no_mangle]
unsafe extern "C" fn tinytranslate_stream_free(s: Option<Box<Stream>>) {
    drop(s)
}
#[no_mangle]
unsafe extern "C" fn tinytranslate_free(tr: Option<Box<Translator>>) {
    drop(tr)
}
#[no_mangle]
unsafe extern "C" fn tinytranslate_core_free(core: Option<Box<Arc<SharedCore>>>) {
    drop(core)
}
