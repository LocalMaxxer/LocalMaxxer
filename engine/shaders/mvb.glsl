#extension GL_EXT_buffer_reference : require
#extension GL_EXT_buffer_reference_uvec2 : require
#extension GL_KHR_shader_subgroup_clustered : require
#extension GL_EXT_control_flow_attributes : require

layout(local_size_x = 256) in;

#include "tile.glsl"

layout(buffer_reference, std430, buffer_reference_align = 16) readonly buffer U4 { uvec4 v[]; };

layout(push_constant) uniform P {
    U32 w;
    F32 sc;
    F32 x;
    F32 y;
    uint cols;
    uint rows;
    uint n_tok;
    uint x_stride;
    uint y_stride;
    uint kind;
    uint split_cols;
    uint part_stride;
} p;

const uint NT = 8u;
const uint CH = 512u;
const uint LS = 17u;
const uint TS = 136u;

#if KIND == 3
const uint BPW = 1u;
const uint WD = 64u;
const uint NW = 16u;
#else
const uint BPW = KIND == 0 ? 1u : (KIND == 1 ? 2u : 4u);
const uint WD = 16u / BPW;
const uint NW = 16u * BPW;
#endif

shared vec4 xs[NT * TS];
shared float xb[NT * 32u];

uint scb(uvec4 h, uint b) {
    uint wv = b < 4u ? h.y : (b < 8u ? h.z : h.w);
    return (wv >> (8u * (b & 3u))) & 0xFFu;
}

void load_row(uint row, uint c0, uint q, uint cw, out uint u[NW], out float dd[4], out float mm[4]) {
    U4 w4 = U4(p.w);
#if KIND == 3
    uint k = c0 + q * 64u;
    uint j = k >> 5;
    uint s = j & 7u;
    uint base = row * ((p.cols >> 8) * 36u) + (j >> 3) * 36u;
    bool ok = q * 64u < cw;
    uvec4 h = ok ? w4.v[base >> 2] : uvec4(0u);
    vec2 dm = unpackHalf2x16(h.x);
    [[unroll]] for (uint b = 0u; b < 2u; b++) {
        uint ss = s + b;
        uint scv;
        uint mn;
        if (ss < 4u) {
            scv = scb(h, ss) & 63u;
            mn = scb(h, ss + 4u) & 63u;
        } else {
            scv = (scb(h, ss + 4u) & 0xFu) | ((scb(h, ss - 4u) >> 6u) << 4u);
            mn = (scb(h, ss + 4u) >> 4u) | ((scb(h, ss) >> 6u) << 4u);
        }
        dd[2u * b] = dm.x * float(scv);
        dd[2u * b + 1u] = dd[2u * b];
        mm[2u * b] = dm.y * float(mn);
        mm[2u * b + 1u] = mm[2u * b];
    }
    uint qi = (base + 4u + 8u * (s >> 1)) >> 2;
    uvec4 q0 = ok ? w4.v[qi] : uvec4(0u);
    uvec4 q1 = ok ? w4.v[qi + 1u] : uvec4(0u);
    uint qw[8] = uint[8](q0.x, q0.y, q0.z, q0.w, q1.x, q1.y, q1.z, q1.w);
    [[unroll]] for (uint e = 0u; e < 8u; e++) {
        u[e] = qw[e] & 0x0F0F0F0Fu;
        u[e + 8u] = (qw[e] >> 4u) & 0x0F0F0F0Fu;
    }
#else
    uint i = ((row * p.cols + c0 + q * WD) * BPW) >> 4;
    [[unroll]] for (uint j = 0u; j < 4u * BPW; j++) {
        bool ok = j * 8u * WD + q * WD < cw;
        uvec4 a = ok ? w4.v[i + j * 8u] : uvec4(0u);
#if KIND == 0
        a ^= uvec4(0x80808080u);
#endif
        u[4u * j] = a.x;
        u[4u * j + 1u] = a.y;
        u[4u * j + 2u] = a.z;
        u[4u * j + 3u] = a.w;
    }
#if KIND == 0
    uint si = (row * p.cols + c0 + q * 16u) >> 5;
    [[unroll]] for (uint j = 0u; j < 4u; j++) {
        bool ok = j * 128u + q * 16u < cw;
        dd[j] = ok ? p.sc.v[si + j * 4u] : 0.0;
        mm[j] = 128.0 * dd[j];
    }
#else
    [[unroll]] for (uint j = 0u; j < 4u; j++) {
        dd[j] = 1.0;
        mm[j] = 0.0;
    }
#endif
#endif
}

vec4 quarter(uint u[NW], uint i) {
#if KIND == 1
    uint a = u[2u * i];
    uint b = u[2u * i + 1u];
    return vec4(uintBitsToFloat(a << 16), uintBitsToFloat(a & 0xFFFF0000u), uintBitsToFloat(b << 16), uintBitsToFloat(b & 0xFFFF0000u));
#elif KIND == 2
    return uintBitsToFloat(uvec4(u[4u * i], u[4u * i + 1u], u[4u * i + 2u], u[4u * i + 3u]));
#else
    uint w = u[i];
    return vec4(float(w & 0xFFu), float((w >> 8u) & 0xFFu), float((w >> 16u) & 0xFFu), float(w >> 24u));
#endif
}

void main() {
    uint tid = gl_LocalInvocationID.x;
    uint q = tid & 7u;
    uint rg = tid >> 3;
    uint rbase = gl_WorkGroupID.x * (32u * R) + rg;
    uint sp = gl_WorkGroupID.y;
    uint nt = min(p.n_tok, NT);
    uint c_begin = sp * p.split_cols;
    uint c_end = min(p.cols, c_begin + p.split_cols);
    float a[R][NT];
    [[unroll]] for (uint r = 0u; r < R; r++) {
        [[unroll]] for (uint t = 0u; t < NT; t++) a[r][t] = 0.0;
    }
    uint nch = (c_end - c_begin + CH - 1u) / CH;
    uint rot = nch > 1u ? (gl_WorkGroupID.x + gl_WorkGroupID.y * 3u) % nch : 0u;
    for (uint k = 0u; k < nch; k++) {
        uint idx = k + rot;
        if (idx >= nch) idx -= nch;
        uint c0 = c_begin + idx * CH;
        uint cw = min(CH, c_end - c0);
        barrier();
        for (uint i = tid; i < NT * (CH / 4u); i += 256u) {
            uint t = i >> 7;
            uint k = (i & 127u) * 4u;
            vec4 v = vec4(0.0);
            if (t < nt && k < cw) {
                uint o = t * p.x_stride + c0 + k;
                v = vec4(p.x.v[o], p.x.v[o + 1u], p.x.v[o + 2u], p.x.v[o + 3u]);
            }
            uint lq = (k / WD) & 7u;
            uint c = (k / (8u * WD)) * WD + (k % WD);
            xs[t * TS + lq * LS + (c >> 2)] = v;
        }
        barrier();
        {
            uint t = tid >> 5;
            uint lq = (tid >> 2) & 7u;
            uint seg = tid & 3u;
            uint base = t * TS + lq * LS + seg * 4u;
            vec4 s = xs[base] + xs[base + 1u] + xs[base + 2u] + xs[base + 3u];
            xb[tid] = s.x + s.y + s.z + s.w;
        }
        barrier();
        uint u[R][NW];
        float dd[R][4];
        float mm[R][4];
        [[unroll]] for (uint r = 0u; r < R; r++) load_row(min(rbase + r * 32u, p.rows - 1u), c0, q, cw, u[r], dd[r], mm[r]);
        [[unroll]] for (uint seg = 0u; seg < 4u; seg++) {
            float s[R][NT];
            [[unroll]] for (uint r = 0u; r < R; r++) {
                [[unroll]] for (uint t = 0u; t < NT; t++) s[r][t] = 0.0;
            }
            [[unroll]] for (uint qq = 0u; qq < 4u; qq++) {
                uint i = seg * 4u + qq;
                vec4 f[R];
                [[unroll]] for (uint r = 0u; r < R; r++) f[r] = quarter(u[r], i);
                [[unroll]] for (uint t = 0u; t < NT; t++) {
                    vec4 xv = xs[t * TS + q * LS + i];
                    [[unroll]] for (uint r = 0u; r < R; r++) s[r][t] += dot(f[r], xv);
                }
            }
            [[unroll]] for (uint t = 0u; t < NT; t++) {
                float xsum = xb[t * 32u + q * 4u + seg];
                [[unroll]] for (uint r = 0u; r < R; r++) a[r][t] += dd[r][seg] * s[r][t] - mm[r][seg] * xsum;
            }
        }
    }
    float o[R];
    [[unroll]] for (uint r = 0u; r < R; r++) o[r] = 0.0;
    [[unroll]] for (uint t = 0u; t < NT; t++) {
        [[unroll]] for (uint r = 0u; r < R; r++) {
            float v = subgroupClusteredAdd(a[r][t], 8u);
            if (q == t) o[r] = v;
        }
    }
    if (q < nt) {
        uint off = gl_NumWorkGroups.y > 1u ? sp * p.part_stride : 0u;
        [[unroll]] for (uint r = 0u; r < R; r++) {
            uint row = rbase + r * 32u;
            if (row < p.rows) p.y.v[off + q * p.y_stride + row] = o[r];
        }
    }
}
