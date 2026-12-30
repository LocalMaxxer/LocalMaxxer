#define DS 1
#include "tile.glsl"
#include "xreg.glsl"

layout(constant_id = 0) const uint KIND = 3u;

float f16at(U32 w, uint i) {
    uint a = w.v[i >> 1];
    return unpackHalf2x16((i & 1u) != 0u ? (a >> 16) : (a & 0xFFFFu)).x;
}

uint small_size(uint kind) {
    return kind == 22u ? 18u : kind == 23u ? 22u : kind == 24u ? 24u : 20u;
}

float small_val(uint kind, U32 w, U32 grid, uint b, uint l) {
    uint head = kind == 22u ? 2u : kind == 23u ? 6u : kind == 24u ? 8u : 4u;
    uint q = rb(w, b + head + (l & 15u));
    uint n = l < 16u ? (q & 15u) : (q >> 4);
    float d = hf(w, b);
    if (kind == 22u) return d * s8(grid.v[GKV + (n >> 2)], n & 3u);
    if (kind == 25u) return d * float(n) + hf(w, b + 2u);
    uint hb = kind == 23u ? 2u : 4u;
    n |= ((rb(w, b + hb + (l >> 3)) >> (l & 7u)) & 1u) << 4;
    return kind == 23u ? d * (float(n) - 16.0) : d * float(n) + hf(w, b + 2u);
}

vec2 q2k_scale(U32 w, uint base, uint i) {
    uint s = (w.v[base + (i >> 2)] >> (8u * (i & 3u))) & 0xFFu;
    vec2 dm = unpackHalf2x16(w.v[base + 20u]);
    return vec2(dm.x * float(s & 15u), dm.y * float(s >> 4));
}

float q3k_scale(U32 w, uint b, uint i) {
    uint r = rb(w, b + 96u + (i & 7u));
    uint lo = i < 8u ? (r & 15u) : (r >> 4);
    uint hi = (rb(w, b + 104u + (i & 3u)) >> (2u * (i >> 2))) & 3u;
    return hf(w, b + 108u) * (float(lo | (hi << 4)) - 32.0);
}

uint tri4(U32 w, uint base, uint i) {
    uint q;
    uint n;
    if (i < 80u) {
        q = w.v[base + ((i & 15u) >> 2)];
        n = i >> 4;
    } else if (i < 120u) {
        q = w.v[base + 4u + (((i - 80u) & 7u) >> 2)];
        n = (i - 80u) >> 3;
    } else {
        q = (w.v[base + 6u] & 0xFFFFu) * 0x10001u;
        n = (i - 120u) >> 1;
    }
    uint a = q & 0x00FF00FFu;
    uint b = (q >> 8) & 0x00FF00FFu;
    for (uint k = 0u; k < n; k++) {
        a = (a * 3u) & 0x00FF00FFu;
        b = (b * 3u) & 0x00FF00FFu;
    }
    if (i >= 120u) {
        a = (a & 0xFFFFu) | (((a >> 16) * 3u & 0xFFu) << 16);
        b = (b & 0xFFFFu) | (((b >> 16) * 3u & 0xFFu) << 16);
    }
    return (((a * 3u) >> 8) & 0x00030003u) | ((((b * 3u) >> 8) & 0x00030003u) << 8);
}

void any8(U32 w, F32 sc, U32 grid, uint cols, uint row, uint k0, uint part, out float v[8]) {
    if (KIND <= 2u) {
        dec8(w, sc, KIND, cols, row, k0, part, v);
    } else if (KIND == 19u) {
        uint o = row * cols + k0 + part * 8u;
        [[unroll]] for (uint e = 0u; e < 8u; e++) v[e] = f16at(w, o + e);
    } else if (KIND == 17u) {
        uint base = (row * (cols >> 8) + (k0 >> 8)) * 21u;
        uint j = (k0 >> 5) & 7u;
        vec2 dm = q2k_scale(w, base, 2u * j + (part >> 1));
        uint o = base + 4u + (j >> 2) * 8u + part * 2u;
        uint sh = 2u * (j & 3u);
        uint a = w.v[o] >> sh;
        uint b = w.v[o + 1u] >> sh;
        [[unroll]] for (uint e = 0u; e < 4u; e++) {
            v[e] = dm.x * float((a >> (8u * e)) & 3u) - dm.y;
            v[e + 4u] = dm.x * float((b >> (8u * e)) & 3u) - dm.y;
        }
    } else if (KIND == 18u) {
        uint b = (row * (cols >> 8) + (k0 >> 8)) * 110u;
        uint j = (k0 >> 5) & 7u;
        float d = q3k_scale(w, b, 2u * j + (part >> 1));
        uint sh = 2u * (j & 3u);
        uint l = part * 8u;
        uint qo = b + 32u + (j >> 2) * 32u + l;
        uvec2 q = uvec2(rw(w, qo), rw(w, qo + 4u)) >> sh;
        uvec2 h = uvec2(rw(w, b + l), rw(w, b + l + 4u)) >> j;
        [[unroll]] for (uint e = 0u; e < 4u; e++) {
            v[e] = d * (float(((q.x >> (8u * e)) & 3u) + 4u * ((h.x >> (8u * e)) & 1u)) - 4.0);
            v[e + 4u] = d * (float(((q.y >> (8u * e)) & 3u) + 4u * ((h.y >> (8u * e)) & 1u)) - 4.0);
        }
    } else if (KIND >= 22u && KIND <= 25u) {
        uint b = (row * (cols >> 5) + (k0 >> 5)) * small_size(KIND);
        [[unroll]] for (uint e = 0u; e < 8u; e++) v[e] = small_val(KIND, w, grid, b, part * 8u + e);
    } else if (KIND == 26u) {
        uint b = (row * (cols >> 7) + (k0 >> 7)) * 18u;
        uint q = rb(w, b + 2u + ((k0 >> 5) & 3u) * 4u + part);
        float d = hf(w, b);
        [[unroll]] for (uint e = 0u; e < 8u; e++) v[e] = ((q >> e) & 1u) != 0u ? d : -d;
    } else if (KIND == 27u || KIND == 28u) {
        uint b = KIND == 27u ? (row * (cols >> 6) + (k0 >> 6)) * 18u : (row * (cols >> 7) + (k0 >> 7)) * 34u;
        uint q = rb2(w, b + 2u + ((k0 >> 5) & (KIND == 27u ? 1u : 3u)) * 8u + part * 2u);
        float d = hf(w, b);
        [[unroll]] for (uint e = 0u; e < 8u; e++) v[e] = d * (float((q >> (2u * e)) & 3u) - 1.0);
    } else if (KIND == 29u) {
        uint b = (row * (cols >> 7) + (k0 >> 7)) * 7u;
        uint i = (k0 & 127u) + part * 8u;
        float d = unpackHalf2x16(w.v[b + 6u]).y;
        uint q0 = tri4(w, b, i);
        uint q1 = tri4(w, b, i + 4u);
        [[unroll]] for (uint e = 0u; e < 4u; e++) {
            v[e] = d * (float((q0 >> (8u * e)) & 3u) - 1.0);
            v[e + 4u] = d * (float((q1 >> (8u * e)) & 3u) - 1.0);
        }
    } else {
        dec8x(w, grid, KIND, cols, row, k0, part, v);
    }
}

float any32(U32 w, F32 sc, U32 grid, uint cols, uint row, uint j, float xr[32]) {
    if (KIND == 17u) {
        uint base = (row * (cols >> 8) + (j >> 3)) * 21u;
        uint s = j & 7u;
        vec2 a = q2k_scale(w, base, 2u * s);
        vec2 b = q2k_scale(w, base, 2u * s + 1u);
        uint o = base + 4u + (s >> 2) * 8u;
        uint sh = 2u * (s & 3u);
        vec2 sum = vec2(0.0);
        vec2 xs = vec2(0.0);
        [[unroll]] for (uint k = 0u; k < 4u; k++) {
            uint p = w.v[o + k] >> sh;
            uint q = w.v[o + 4u + k] >> sh;
            [[unroll]] for (uint e = 0u; e < 4u; e++) {
                vec2 x = vec2(xr[4u * k + e], xr[16u + 4u * k + e]);
                sum += vec2(float((p >> (8u * e)) & 3u), float((q >> (8u * e)) & 3u)) * x;
                xs += x;
            }
        }
        return a.x * sum.x - a.y * xs.x + b.x * sum.y - b.y * xs.y;
    }
    if (KIND == 18u) {
        uint b = (row * (cols >> 8) + (j >> 3)) * 110u;
        uint s = j & 7u;
        uint qo = b + 32u + (s >> 2) * 32u;
        uint sh = 2u * (s & 3u);
        vec2 sum = vec2(0.0);
        [[unroll]] for (uint k = 0u; k < 8u; k++) {
            uint q = rw(w, qo + 4u * k) >> sh;
            uint h = rw(w, b + 4u * k) >> s;
            float t = 0.0;
            [[unroll]] for (uint e = 0u; e < 4u; e++) t += (float(((q >> (8u * e)) & 3u) + 4u * ((h >> (8u * e)) & 1u)) - 4.0) * xr[4u * k + e];
            if (k < 4u) sum.x += t; else sum.y += t;
        }
        return q3k_scale(w, b, 2u * s) * sum.x + q3k_scale(w, b, 2u * s + 1u) * sum.y;
    }
    if (KIND <= 2u || KIND == 19u || (KIND >= 22u && KIND <= 29u)) {
        float t = 0.0;
        float v[8];
        [[unroll]] for (uint part = 0u; part < 4u; part++) {
            any8(w, sc, grid, cols, row, j * 32u, part, v);
            [[unroll]] for (uint e = 0u; e < 8u; e++) t += v[e] * xr[part * 8u + e];
        }
        return t;
    }
    return xsub_r(KIND, w, grid, row, cols, j, xr);
}
