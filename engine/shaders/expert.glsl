shared uvec2 book[KIND == 15u ? 2048u : 384u];

void open_book(U64 grid) {
    uint n = KIND == 15u ? 2048u : 384u;
    uint base = KIND == 15u ? 0u : 2048u;
    for (uint i = gl_LocalInvocationID.x; i < n; i += 64u) book[i] = grid.v[base + i];
    barrier();
}

struct Part {
    uint w[16];
    float d;
};

Part grab(U32 b, uint row, uint cols, uint sb) {
    Part o;
    uint size = KIND == 15u ? 50u : 66u;
    uint at = (row * (cols >> 8) + sb) * size;
    uint a = at >> 2;
    bool odd = (at & 2u) != 0u;
    uint r[17];
    uint n = KIND == 15u ? 12u : 16u;
    [[unroll]] for (uint k = 0u; k < 17u; k++) r[k] = k <= n ? b.v[a + k] : 0u;
    [[unroll]] for (uint k = 0u; k < 16u; k++) o.w[k] = k < n ? (odd ? r[k + 1u] : (r[k] >> 16) | (r[k + 1u] << 16)) : 0u;
    o.d = unpackHalf2x16(odd ? r[0] >> 16 : r[0] & 0xFFFFu).x;
    return o;
}

void read8(Part s, uint ib, out uint v[8], out float k, out float z) {
    if (KIND == 15u) {
        uint q = s.w[ib];
        uint h = s.w[8u + (ib >> 1)] >> ((ib & 1u) << 4);
        [[unroll]] for (uint l = 0u; l < 4u; l++) {
            uvec2 g = book[((q >> (8u * l)) & 255u) | (((h >> (3u * l)) & 7u) << 8)];
            v[2u * l] = g.x;
            v[2u * l + 1u] = g.y;
        }
        k = s.d * float(2u * ((h >> 12) & 7u) + 1u);
        z = (h & 0x8000u) != 0u ? -1.125 : -0.875;
    } else {
        uint q = s.w[2u * ib];
        uint h = s.w[2u * ib + 1u];
        [[unroll]] for (uint l = 0u; l < 4u; l++) {
            uvec2 g = book[(q >> (8u * l)) & 255u];
            uvec2 m = book[256u + ((h >> (7u * l)) & 127u)];
            g = (g ^ m) + (m & 0x01010101u);
            v[2u * l] = g.x;
            v[2u * l + 1u] = g.y;
        }
        k = s.d * (0.5 + float(h >> 28)) * 0.25;
        z = 0.0;
    }
}

int dot32(uint v[8], uvec4 a, uvec4 c) {
    return dot4(v[0], a.x) + dot4(v[1], a.y) + dot4(v[2], a.z) + dot4(v[3], a.w) + dot4(v[4], c.x) + dot4(v[5], c.y) + dot4(v[6], c.z) + dot4(v[7], c.w);
}