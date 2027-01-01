export const kernels = ['linear', 'embed', 'norm', 'attention', 'mix', 'control', 'argmax'] as const;

// 同一语对共用绑定布局。动态偏移选择本次 dispatch 的参数块，s[0..1] 是解码位置和 token。
export function shaders(fp16: boolean) {
    const scalar = fp16 ? 'f16' : 'f32';
    return `
${fp16 ? 'enable f16;' : ''}
@group(0) @binding(0) var<storage,read> p: array<u32>;
@group(0) @binding(1) var<storage,read> w: array<u32>;
@group(0) @binding(2) var<storage,read_write> a: array<f32>;
@group(0) @binding(3) var<storage,read_write> kv: array<${scalar}>;
@group(0) @binding(4) var<storage,read_write> s: array<u32>;
var<workgroup> partial: array<vec4f,64>;
var<workgroup> tmp: array<f32,64>;
var<workgroup> ids: array<u32,64>;
var<workgroup> scores: array<f32,512>;

fn weight(i:u32) -> f32 { return bitcast<f32>(w[i]); }
fn x4(i:u32) -> vec4f { return vec4f(a[i],a[i+1],a[i+2],a[i+3]); }
fn nibble(q:u32) -> vec4f {
    return vec4f((vec4u(q) >> vec4u(0,4,8,12)) & vec4u(15)) - vec4f(7);
}
fn lut(q:u32, b:f32) -> vec4f {
    let v = (vec4u(q) >> vec4u(0,2,4,6)) & vec4u(3);
    return select(vec4f(-1),vec4f(1),v>=vec4u(2)) * select(vec4f(b),vec4f(1),(v==vec4u(0)) | (v==vec4u(3)));
}
// 参数前六项依次为权重、码流、位宽、分组、输出维、输入维。
fn four(i:u32) -> vec4f {
    let b=p[0]; let c=p[1]; let mode=p[2];
    if(mode==0){ return vec4f(weight(b+i),weight(b+i+1),weight(b+i+2),weight(b+i+3)); }
    let g=i/p[3];
    if(mode==2){ return lut(w[c+i/16] >> ((i%16)*2),weight(b))*weight(b+1+g); }
    if(mode==8){ return vec4f(unpack4xI8(w[c+i/4]))*weight(b+g); }
    return nibble(w[c+i/8] >> ((i%8)*4))*weight(b+g);
}

@compute @workgroup_size(64)
fn embed(@builtin(global_invocation_id) idx:vec3u) {
    let i=idx.x*4; let token=s[p[7]+idx.y];
    let v=select(four(token*p[5]+i),vec4f(0),token==0);
    for(var k=0u;k<4;k++){ a[p[6]+idx.y*p[5]+i+k]=v[k]; }
}

// 八个线程协作一行，低 batch 共用解包后的权重。每次读一个 u32 的两个半字。
@compute @workgroup_size(64)
fn linear(@builtin(workgroup_id) wg:vec3u,@builtin(local_invocation_index) t:u32) {
    let row=wg.x*8+t/8; let k=p[5]; let n=p[4]; let count=min(4u,p[9]-wg.y*4);
    var sums=vec4f(0);
    for(var j=(t%8)*8;j<k;j+=64){
        let i=row*k+j;
        var lo:vec4f; var hi:vec4f;
        if(p[2]==4){
            let pair=w[p[1]+i/8]; let scale=weight(p[0]+i/p[3]);
            lo=nibble(pair)*scale; hi=nibble(pair>>16)*scale;
        } else { lo=four(i); hi=four(i+4); }
        for(var r=0u;r<count;r++){
            let x=p[6]+(wg.y*4+r)*k+j;
            sums[r]+=dot(lo,x4(x))+dot(hi,x4(x+4));
        }
    }
    partial[t]=sums; workgroupBarrier();
    if(t%8==0){
        let total=(partial[t]+partial[t+4])+(partial[t+2]+partial[t+6])
                 +(partial[t+1]+partial[t+5])+(partial[t+3]+partial[t+7]);
        for(var r=0u;r<count;r++){
            let dst=p[7]+(wg.y*4+r)*n+row;
            var z=total[r];
            switch p[8] {
                case 1u: { z+=a[dst]; }
                case 2u: { z*=sqrt(f32(n)); }
                case 3u: { z*=1.0/(1.0+exp(-z)); }
                case 4u: { let gate=a[dst]; z*=gate/(1.0+exp(-gate)); }
                default: {}
            }
            a[dst]=z;
        }
    }
}

// RMSNorm；注意力头同时做半维旋转和 head-major KV 写入。
@compute @workgroup_size(64)
fn norm(@builtin(workgroup_id) wg:vec3u,@builtin(local_invocation_index) t:u32) {
    let width=p[3]; let base=wg.x*width; let x=p[1]+base;
    var ss=0.0;
    for(var j=t;j<width;j+=64){ ss+=a[x+j]*a[x+j]; }
    tmp[t]=ss; workgroupBarrier();
    for(var d=32u;d>0;d>>=1){
        if(t<d){tmp[t]+=tmp[t+d];} workgroupBarrier();
    }
    let inv=inverseSqrt(tmp[0]/f32(width)+1e-6);
    if(width!=64){
        for(var j=t;j<width;j+=64){ a[p[2]+base+j]=a[x+j]*inv*weight(p[0]+j); }
        return;
    }
    let pos=select(wg.x/p[4],s[0],p[5]!=0);
    if(t<32){
        let theta=select(0.0,f32(pos)*exp2(-f32(t)*0.41524101186),p[6]!=0);
        let u=a[x+t]*inv*weight(p[0]+t); let v=a[x+t+32]*inv*weight(p[0]+t+32);
        let left=u*cos(theta)-v*sin(theta); let right=v*cos(theta)+u*sin(theta);
        if(p[7]!=0){
            let dst=p[2]+((wg.x%p[4])*p[8]+pos)*64+t;
            kv[dst]=${scalar}(left); kv[dst+32]=${scalar}(right);
            kv[dst+p[9]]=${scalar}(a[p[10]+base+t]);
            kv[dst+p[9]+32]=${scalar}(a[p[10]+base+t+32]);
        }else{ a[p[2]+base+t]=left; a[p[2]+base+t+32]=right; }
    }
}

// 在一个 workgroup 内沿 K 切成 64 路，合并最大值与分母，再并行计算 V 的各维。
@compute @workgroup_size(64)
fn attention(@builtin(workgroup_id) wg:vec3u,@builtin(local_invocation_index) t:u32) {
    let len=select(p[4],s[0]+1,p[4]==0);
    let q=p[0]+wg.x*64; let b=p[2]+((wg.x%10)/p[3])*p[5]*64;
    var mx=-3.4e38;
    for(var i=t;i<len;i+=64){
        var z=0.0;
        for(var j=0u;j<64;j++){ z+=a[q+j]*f32(kv[b+i*64+j]); }
        scores[i]=z*0.125; mx=max(mx,scores[i]);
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
    var acc=0.0;
    for(var i=0u;i<len;i++){ acc+=scores[i]*f32(kv[b+p[6]+i*64+t]); }
    a[p[1]+wg.x*64+t]=acc/tmp[0];
}

@compute @workgroup_size(64)
fn mix(@builtin(global_invocation_id) id:vec3u) {
    var mx=-3.4e38;
    for(var i=0u;i<5;i++){ mx=max(mx,weight(p[0]+i)); }
    var z=0.0; var den=0.0;
    for(var i=0u;i<5;i++){
        let f=exp(weight(p[0]+i)-mx);
        den+=f; z+=f*a[p[1]+i*p[3]+id.x];
    }
    a[p[2]+id.x]=z/den;
}

@compute @workgroup_size(64)
fn control(@builtin(global_invocation_id) id:vec3u) {
    var z=0.0;
    for(var i=0u;i<10;i++){ if((p[2] & (1u<<i))!=0){ z+=weight(p[0]+i*640+id.x); } }
    a[p[1]+id.x]+=z;
}

@compute @workgroup_size(64)
fn argmax(@builtin(local_invocation_index) t:u32) {
    var best=-3.4e38; var token=0u;
    for(var i=t+1;i<p[1];i+=64){
        let value=a[p[0]+i];
        if(value>best){best=value;token=i;}
    }
    tmp[t]=best; ids[t]=token; workgroupBarrier();
    for(var d=32u;d>0;d>>=1){
        if(t<d && (tmp[t+d]>tmp[t] || (tmp[t+d]==tmp[t] && ids[t+d]<ids[t]))){
            tmp[t]=tmp[t+d]; ids[t]=ids[t+d];
        }
        workgroupBarrier();
    }
    if(t==0){ s[1]=ids[0]; s[0]+=1; }
}
`;
}
