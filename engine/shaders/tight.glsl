layout(local_size_x = 64) in;

layout(buffer_reference, std430, buffer_reference_align = 4) readonly buffer U32 { uint v[]; };
layout(buffer_reference, std430, buffer_reference_align = 4) buffer F32 { float v[]; };

layout(push_constant) uniform P {
    U32 w;
    F32 x;
    F32 y;
    uint cols;
    uint rows;
} p;

layout(constant_id = 1) const uint R = 8u;

shared float red[R * 8u];

vec4 four(uint u) {
    return vec4(float(u & 0xFFu), float((u >> 8) & 0xFFu), float((u >> 16) & 0xFFu), float(u >> 24));
}

void main() {
    uint lane = gl_LocalInvocationID.x;
    uint q = (lane & 31u) >> 3;
    uint o = lane & 7u;
    uint lr0 = gl_WorkGroupID.x * R;
    uint nsb = p.cols / 256u;
    uint wpr = nsb * WORDS;
    uint low = (q & 1u) * 16u;
    float acc[R];
    [[unroll]] for (uint r = 0u; r < R; r++) acc[r] = 0.0;
    for (uint b = lane >> 5; b < nsb; b += 2u) {
        uint xo = b * 256u + 64u * q + 4u * o;
        vec4 xa = vec4(p.x.v[xo], p.x.v[xo + 1u], p.x.v[xo + 2u], p.x.v[xo + 3u]);
        vec4 xb = vec4(p.x.v[xo + 32u], p.x.v[xo + 33u], p.x.v[xo + 34u], p.x.v[xo + 35u]);
        float sa = xa.x + xa.y + xa.z + xa.w;
        float sb = xb.x + xb.y + xb.z + xb.w;
        [[unroll]] for (uint r = 0u; r < R; r++) {
            uint lr = lr0 + r;
            if (lr < p.rows) {
                uint base = lr * wpr + b * WORDS;
                vec2 dm = unpackHalf2x16(p.w.v[base]);
                uint s0 = p.w.v[base + 1u];
                uint s1 = p.w.v[base + 2u];
                uint s2 = p.w.v[base + 3u];
                uint c;
                uint m;
                if (q < 2u) {
                    c = (s0 >> low) & 0x3F3Fu;
                    m = (s1 >> low) & 0x3F3Fu;
                } else {
                    uint t = s2 >> low;
                    c = (t & 0x0F0Fu) | ((s0 >> (low + 2u)) & 0x3030u);
                    m = ((t >> 4) & 0x0F0Fu) | ((s1 >> (low + 2u)) & 0x3030u);
                }
                uint qw = p.w.v[base + FIRST + 8u * q + o];
                uint lo = qw & 0x0F0F0F0Fu;
                uint hi = (qw >> 4) & 0x0F0F0F0Fu;
    #ifdef FIVE
                uint up = p.w.v[base + 4u + o] >> (2u * q);
                lo |= (up & 0x01010101u) << 4;
                hi |= (up & 0x02020202u) << 3;
    #endif
                float a = float(c & 0xFFu) * dot(four(lo), xa) + float(c >> 8) * dot(four(hi), xb);
                float z = float(m & 0xFFu) * sa + float(m >> 8) * sb;
                acc[r] += dm.x * a - dm.y * z;
            }
        }
    }
    [[unroll]] for (uint r = 0u; r < R; r++) {
        float t = subgroupAdd(acc[r]);
        if (subgroupElect()) red[r * 8u + gl_SubgroupID] = t;
    }
    barrier();
    if (lane < R && lr0 + lane < p.rows) {
        float t = 0.0;
        for (uint k = 0u; k < gl_NumSubgroups; k++) t += red[lane * 8u + k];
        p.y.v[lr0 + lane] = t;
    }
}
