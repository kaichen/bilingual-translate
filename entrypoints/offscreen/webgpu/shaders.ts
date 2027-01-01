export const kernels = [
    'linear',
    'linear_vec',
    'embed',
    'norm',
    'attention',
    'mix',
    'control',
    'lm_head_reduce',
    'lm_head_final',
] as const;

// 128-bit 向量化激活缓冲 a: array<vec4f>；state 布局：
// s[0]=pos, s[1]=curTok, s[2]=srcLen, s[3]=doneFlag, s[4..11]=output slots (K=8), s[16..]=src_ids
export function shaders(fp16: boolean) {
    const scalar = fp16 ? 'f16' : 'f32';
    return `
${fp16 ? 'enable f16;' : ''}
@group(0) @binding(0) var<storage,read> p: array<u32>;
@group(0) @binding(1) var<storage,read> w: array<u32>;
@group(0) @binding(2) var<storage,read_write> a: array<vec4f>;
@group(0) @binding(3) var<storage,read_write> kv: array<${scalar}>;
@group(0) @binding(4) var<storage,read_write> s: array<u32>;

var<workgroup> wgDone: u32;
var<workgroup> sx: array<vec4f,400>;
var<workgroup> partial: array<vec4f,64>;
var<workgroup> tmp: array<f32,64>;
var<workgroup> ids: array<u32,64>;
var<workgroup> scores: array<f32,512>;

fn weight(i:u32) -> f32 { return bitcast<f32>(w[i]); }
fn w4(i:u32) -> vec4f { return vec4f(weight(i),weight(i+1),weight(i+2),weight(i+3)); }
fn nibble(q:u32) -> vec4f {
    return vec4f((vec4u(q) >> vec4u(0,4,8,12)) & vec4u(15)) - vec4f(7);
}
fn lut4(q:u32, b:f32) -> vec4f {
    let v = (vec4u(q) >> vec4u(0,2,4,6)) & vec4u(3);
    return select(vec4f(-1),vec4f(1),v>=vec4u(2)) * select(vec4f(b),vec4f(1),(v==vec4u(0)) | (v==vec4u(3)));
}
// 参数前六项依次为权重、码流、位宽、分组、输出维、输入维。
fn four(i:u32) -> vec4f {
    let b=p[0]; let c=p[1]; let mode=p[2];
    if(mode==0){ return w4(b+i); }
    let g=i/p[3];
    if(mode==2){ return lut4(w[c+i/16] >> ((i%16)*2),weight(b))*weight(b+1+g); }
    if(mode==8){ return vec4f(unpack4xI8(w[c+i/4]))*weight(b+g); }
    return nibble(w[c+i/8] >> ((i%8)*4))*weight(b+g);
}

@compute @workgroup_size(64)
fn embed(@builtin(global_invocation_id) idx:vec3u) {
    if(p[8]!=0 && s[3]!=0){ return; }
    let i=idx.x*4; let token=s[p[7]+idx.y];
    let v=select(four(token*p[5]+i),vec4f(0),token==0);
    a[(p[6]+idx.y*p[5]+i)>>2]=v;
}

// 解码 rows==1 专核：协作加载输入向量至共享内存 sx，8 行共享片上 SRAM；Q2 一次读 16 元素。
@compute @workgroup_size(64)
fn linear_vec(@builtin(workgroup_id) wg:vec3u,@builtin(local_invocation_index) t:u32) {
    if(t==0u){ wgDone=s[3]; }
    if(workgroupUniformLoad(&wgDone)!=0u){ return; }
    let k=p[5]; let k4=k>>2; let n=p[4]; let row=wg.x*8+t/8;
    let xbase=p[6]>>2;
    for(var j4=t; j4<k4; j4+=64){ sx[j4]=a[xbase+j4]; }
    workgroupBarrier();

    let mode=p[2]; let wb=p[0]; let cb=p[1]; let grp=p[3];
    let tid=t%8;
    var sum=0.0;
    if(mode==2 && (k%128u)==0u){
        let lut_b=weight(wb);
        for(var j=tid*16; j<k; j+=128){
            let i=row*k+j;
            let packed=w[cb+(i>>4)];
            let sc=weight(wb+1u+(i/grp));
            let j4=j>>2;
            sum+=dot(lut4(packed,lut_b),sx[j4])*sc
                +dot(lut4(packed>>8,lut_b),sx[j4+1])*sc
                +dot(lut4(packed>>16,lut_b),sx[j4+2])*sc
                +dot(lut4(packed>>24,lut_b),sx[j4+3])*sc;
        }
    } else if(mode==4){
        for(var j=tid*8; j<k; j+=64){
            let i=row*k+j;
            let pair=w[cb+(i>>3)];
            let sc=weight(wb+(i/grp));
            let j4=j>>2;
            sum+=(dot(nibble(pair),sx[j4])+dot(nibble(pair>>16),sx[j4+1]))*sc;
        }
    } else {
        for(var j=tid*8; j<k; j+=64){
            let i=row*k+j;
            let j4=j>>2;
            sum+=dot(four(i),sx[j4])+dot(four(i+4),sx[j4+1]);
        }
    }
    partial[t].x=sum; workgroupBarrier();
    if(tid==0){
        let total=(partial[t].x+partial[t+4].x)+(partial[t+2].x+partial[t+6].x)
                 +(partial[t+1].x+partial[t+5].x)+(partial[t+3].x+partial[t+7].x);
        tmp[t/8]=total;
    }
    workgroupBarrier();
    // 由 t=0 和 t=32 各自整向量写入 4 个输出，彻底消除 vec4f read-modify-write 数据竞争。
    if(t==0u || t==32u){
        let g4=t/32u;
        let rowBase=wg.x*8u+g4*4u;
        let dst4=(p[7]+rowBase)>>2;
        let ep=p[8];
        var v=vec4f(tmp[g4*4u],tmp[g4*4u+1u],tmp[g4*4u+2u],tmp[g4*4u+3u]);
        switch ep {
            case 1u: { v += a[dst4]; }
            case 2u: { v *= sqrt(f32(n)); }
            case 3u: { v *= vec4f(1.0)/(vec4f(1.0)+exp(-v)); }
            case 4u: { let gate=a[dst4]; v *= gate/(vec4f(1.0)+exp(-gate)); }
            default: {}
        }
        a[dst4]=v;
    }
}

// 编码 rows>=1 核：128-bit vec4f 激活读取 + Q2 16-elem 快路径 + 4 行权重复用。
@compute @workgroup_size(64)
fn linear(@builtin(workgroup_id) wg:vec3u,@builtin(local_invocation_index) t:u32) {
    let row=wg.x*8+t/8; let k=p[5]; let n=p[4]; let count=min(4u,p[9]-wg.y*4);
    let mode=p[2]; let wb=p[0]; let cb=p[1]; let grp=p[3];
    let tid=t%8;
    var sums=vec4f(0);
    if(mode==2 && (k%128u)==0u){
        let lut_b=weight(wb);
        for(var j=tid*16; j<k; j+=128){
            let i=row*k+j;
            let packed=w[cb+(i>>4)];
            let sc=weight(wb+1u+(i/grp));
            let w0=lut4(packed,lut_b)*sc;
            let w1=lut4(packed>>8,lut_b)*sc;
            let w2=lut4(packed>>16,lut_b)*sc;
            let w3=lut4(packed>>24,lut_b)*sc;
            for(var r=0u;r<count;r++){
                let x4=((p[6]+(wg.y*4+r)*k+j)>>2);
                sums[r]+=dot(w0,a[x4])+dot(w1,a[x4+1])+dot(w2,a[x4+2])+dot(w3,a[x4+3]);
            }
        }
    } else if(mode==4){
        for(var j=tid*8; j<k; j+=64){
            let i=row*k+j;
            let pair=w[cb+(i>>3)];
            let sc=weight(wb+(i/grp));
            let lo=nibble(pair)*sc;
            let hi=nibble(pair>>16)*sc;
            for(var r=0u;r<count;r++){
                let x4=((p[6]+(wg.y*4+r)*k+j)>>2);
                sums[r]+=dot(lo,a[x4])+dot(hi,a[x4+1]);
            }
        }
    } else {
        for(var j=tid*8; j<k; j+=64){
            let i=row*k+j;
            let lo=four(i);
            let hi=four(i+4);
            for(var r=0u;r<count;r++){
                let x4=((p[6]+(wg.y*4+r)*k+j)>>2);
                sums[r]+=dot(lo,a[x4])+dot(hi,a[x4+1]);
            }
        }
    }
    partial[t]=sums; workgroupBarrier();
    if(tid==0){
        let total=(partial[t]+partial[t+4])+(partial[t+2]+partial[t+6])
                 +(partial[t+1]+partial[t+5])+(partial[t+3]+partial[t+7]);
        partial[t/8]=total;
    }
    workgroupBarrier();
    if(t==0u || t==32u){
        let g4=t/32u;
        let rowBase=wg.x*8u+g4*4u;
        let ep=p[8];
        let v0=partial[g4*4u];
        let v1=partial[g4*4u+1u];
        let v2=partial[g4*4u+2u];
        let v3=partial[g4*4u+3u];
        for(var r=0u;r<count;r++){
            let dst4=(p[7]+(wg.y*4u+r)*n+rowBase)>>2;
            var v=vec4f(v0[r],v1[r],v2[r],v3[r]);
            switch ep {
                case 1u: { v += a[dst4]; }
                case 2u: { v *= sqrt(f32(n)); }
                case 3u: { v *= vec4f(1.0)/(vec4f(1.0)+exp(-v)); }
                case 4u: { let gate=a[dst4]; v *= gate/(vec4f(1.0)+exp(-gate)); }
                default: {}
            }
            a[dst4]=v;
        }
    }
}

// RMSNorm；注意力头同时做半维旋转和 head-major KV 写入。
@compute @workgroup_size(64)
fn norm(@builtin(workgroup_id) wg:vec3u,@builtin(local_invocation_index) t:u32) {
    if(p[5]!=0){
        if(t==0u){ wgDone=s[3]; }
        if(workgroupUniformLoad(&wgDone)!=0u){ return; }
    }
    let width=p[3]; let base=wg.x*width; let x4=(p[1]+base)>>2; let w4count=width>>2;
    var ss=0.0;
    for(var j4=t; j4<w4count; j4+=64){
        let v=a[x4+j4];
        ss+=dot(v,v);
    }
    tmp[t]=ss; workgroupBarrier();
    for(var d=32u;d>0;d>>=1){
        if(t<d){tmp[t]+=tmp[t+d];} workgroupBarrier();
    }
    let inv=inverseSqrt(tmp[0]/f32(width)+1e-6);
    if(width!=64){
        let d4=(p[2]+base)>>2;
        for(var j4=t; j4<w4count; j4+=64){
            a[d4+j4]=a[x4+j4]*inv*w4(p[0]+j4*4);
        }
        return;
    }
    let pos=select(wg.x/p[4],s[0],p[5]!=0);
    if(p[7]!=0){
        if(t<32u){
            let theta=select(0.0,f32(pos)*exp2(-f32(t)*0.41524101186),p[6]!=0);
            let ct=cos(theta); let st=sin(theta);
            let u=a[x4+(t>>2)][t&3u]*inv*weight(p[0]+t);
            let v=a[x4+((t+32u)>>2)][t&3u]*inv*weight(p[0]+t+32u);
            let dst=p[2]+((wg.x%p[4])*p[8]+pos)*64u+t;
            kv[dst]=${scalar}(u*ct-v*st);
            kv[dst+32u]=${scalar}(v*ct+u*st);
            let vbase=(p[10]+base)>>2;
            kv[dst+p[9]]=${scalar}(a[vbase+(t>>2)][t&3u]);
            kv[dst+p[9]+32u]=${scalar}(a[vbase+((t+32u)>>2)][t&3u]);
        }
    } else if(t<8u){
        // 每个线程独占写出 1 个低半 vec4f 和 1 个高半 vec4f，彻底消除 lane 写入竞争。
        let t0=t*4u;
        let idx4=vec4f(f32(t0),f32(t0+1u),f32(t0+2u),f32(t0+3u));
        let theta=select(vec4f(0.0),f32(pos)*exp2(-idx4*0.41524101186),p[6]!=0);
        let ct=cos(theta); let st=sin(theta);
        let u=a[x4+t]*inv*w4(p[0]+t0);
        let v=a[x4+t+8u]*inv*w4(p[0]+t0+32u);
        let d4=(p[2]+base)>>2;
        a[d4+t]=u*ct-v*st;
        a[d4+t+8u]=v*ct+u*st;
    }
}

// 向量化 attention：p[4]==0u -> decode self-attn (s[0]+1); p[4]==1u -> cross-attn (s[2]); >1 -> encoder self-attn (p[4])。
@compute @workgroup_size(64)
fn attention(@builtin(workgroup_id) wg:vec3u,@builtin(local_invocation_index) t:u32) {
    if(p[4]==0u || p[4]==1u){
        if(t==0u){ wgDone=s[3]; }
        if(workgroupUniformLoad(&wgDone)!=0u){ return; }
    }
    let len=select(select(p[4],s[2],p[4]==1u),s[0]+1u,p[4]==0u);
    let q4=(p[0]+wg.x*64)>>2;
    let b=p[2]+((wg.x%10)/p[3])*p[5]*64;
    if(t<16u){ sx[t]=a[q4+t]; }
    workgroupBarrier();

    var mx=-3.4e38;
    for(var i=t;i<len;i+=64){
        let kb=b+i*64;
        var z=0.0;
        for(var j4=0u;j4<16u;j4++){
            let j=kb+j4*4;
            let kv4=vec4f(f32(kv[j]),f32(kv[j+1]),f32(kv[j+2]),f32(kv[j+3]));
            z+=dot(sx[j4],kv4);
        }
        let sc=z*0.125;
        scores[i]=sc; mx=max(mx,sc);
    }
    tmp[t]=mx; workgroupBarrier();
    for(var d=32u;d>0;d>>=1){
        if(t<d){tmp[t]=max(tmp[t],tmp[t+d]);} workgroupBarrier();
    }
    mx=tmp[0]; workgroupBarrier();
    var den=0.0;
    for(var i=t;i<len;i+=64){ let prob=exp(scores[i]-mx); scores[i]=prob; den+=prob; }
    tmp[t]=den; workgroupBarrier();
    for(var d=32u;d>0;d>>=1){
        if(t<d){tmp[t]+=tmp[t+d];} workgroupBarrier();
    }
    let invDen=1.0/tmp[0];
    if(t<16u){
        var acc=vec4f(0.0);
        let vb=b+p[6]+t*4;
        for(var i=0u;i<len;i++){
            let j=vb+i*64;
            let vv=vec4f(f32(kv[j]),f32(kv[j+1]),f32(kv[j+2]),f32(kv[j+3]));
            acc+=scores[i]*vv;
        }
        a[((p[1]+wg.x*64)>>2)+t]=acc*invDen;
    }
}

@compute @workgroup_size(64)
fn mix(@builtin(global_invocation_id) id:vec3u) {
    let i4=id.x;
    var mx=-3.4e38;
    for(var i=0u;i<5;i++){ mx=max(mx,weight(p[0]+i)); }
    var z=vec4f(0.0); var den=0.0;
    let p3_4=p[3]>>2;
    let base4=p[1]>>2;
    for(var i=0u;i<5;i++){
        let f=exp(weight(p[0]+i)-mx);
        den+=f; z+=f*a[base4+i*p3_4+i4];
    }
    a[(p[2]>>2)+i4]=z/den;
}

@compute @workgroup_size(64)
fn control(@builtin(global_invocation_id) id:vec3u) {
    if(s[3]!=0){ return; }
    let i4=id.x;
    let i=i4*4;
    var z=vec4f(0.0);
    for(var k=0u;k<10;k++){
        if((p[2] & (1u<<k))!=0){ z+=w4(p[0]+k*640+i); }
    }
    a[(p[1]>>2)+i4]+=z;
}

// 融合 LM-head 第一阶段：64 workgroup × 64 线程，共享内存缓存 256-dim 输入，零 24576 写回！
@compute @workgroup_size(64)
fn lm_head_reduce(@builtin(workgroup_id) wg:vec3u,@builtin(local_invocation_index) t:u32) {
    if(t==0u){ wgDone=s[3]; }
    if(workgroupUniformLoad(&wgDone)!=0u){ return; }
    let wb=p[0]; let cb=p[1]; let grp=p[3]; let vocab=p[4]; let k=p[5]; let k4=k>>2;
    let xbase=p[6]>>2;
    sx[t]=a[xbase+t];
    workgroupBarrier();

    let rowsPerWg=384u;
    let rStart=wg.x*rowsPerWg;
    let rEnd=min(vocab,rStart+rowsPerWg);
    var best=-3.4e38;
    var bestId=2u;
    for(var row=rStart+t; row<rEnd; row+=64u){
        if(row==0u){ continue; }
        var sum=0.0;
        let rowBase=row*k;
        for(var j4=0u; j4<k4; j4+=2u){
            let elem=rowBase+j4*4u;
            let pair=w[cb+(elem>>3)];
            let sc=weight(wb+(elem/grp));
            sum+=(dot(nibble(pair),sx[j4])+dot(nibble(pair>>16),sx[j4+1u]))*sc;
        }
        if(sum>best || (sum==best && row<bestId)){
            best=sum; bestId=row;
        }
    }
    tmp[t]=best; ids[t]=bestId; workgroupBarrier();
    for(var d=32u;d>0;d>>=1){
        if(t<d && (tmp[t+d]>tmp[t] || (tmp[t+d]==tmp[t] && ids[t+d]<ids[t]))){
            tmp[t]=tmp[t+d]; ids[t]=ids[t+d];
        }
        workgroupBarrier();
    }
    if(t==0){
        a[(p[7]>>2)+wg.x]=vec4f(tmp[0],bitcast<f32>(ids[0]),0.0,0.0);
    }
}

// 融合 LM-head 第二阶段：归约 64 路候选，写回 s[1]、s[4+slot]，EOS 置 s[3]=1u。
@compute @workgroup_size(64)
fn lm_head_final(@builtin(local_invocation_index) t:u32) {
    let slot=p[1];
    if(t==0u){ wgDone=s[3]; }
    if(workgroupUniformLoad(&wgDone)!=0u){
        if(t==0u){ s[4u+slot]=2u; }
        return;
    }
    let entry=a[(p[0]>>2)+t];
    tmp[t]=entry.x; ids[t]=bitcast<u32>(entry.y);
    workgroupBarrier();
    for(var d=32u;d>0;d>>=1){
        if(t<d && (tmp[t+d]>tmp[t] || (tmp[t+d]==tmp[t] && ids[t+d]<ids[t]))){
            tmp[t]=tmp[t+d]; ids[t]=ids[t+d];
        }
        workgroupBarrier();
    }
    if(t==0){
        let tok=ids[0];
        s[1]=tok;
        s[4u+slot]=tok;
        if(tok==2u){ s[3]=1u; } else { s[0]+=1u; }
    }
}
`;
}
