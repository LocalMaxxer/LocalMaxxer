#extension GL_EXT_buffer_reference : require
#extension GL_EXT_buffer_reference_uvec2 : require
#extension GL_EXT_control_flow_attributes : require
#ifndef LMX_NODOT8
#extension GL_EXT_integer_dot_product : require
#endif
#extension GL_KHR_shader_subgroup_basic : require
#extension GL_KHR_shader_subgroup_ballot : require

layout(buffer_reference, std430, buffer_reference_align = 16) readonly buffer U128 { uvec4 v[]; };
layout(buffer_reference, std430, buffer_reference_align = 8) readonly buffer U64 { uvec2 v[]; };
layout(buffer_reference, std430, buffer_reference_align = 4) buffer U32 { uint v[]; };
layout(buffer_reference, std430, buffer_reference_align = 4) buffer F32 { float v[]; };

layout(constant_id = 9) const uint SHARE = 1u;

uvec4 same4(U128 b, uint i) {
    if (SHARE == 0u) return b.v[i];
    if (SHARE == 1u) return subgroupBroadcastFirst(b.v[i]);
    uvec4 r = uvec4(0u);
    if (subgroupElect()) r = b.v[i];
    return subgroupBroadcastFirst(r);
}

layout(constant_id = 8) const uint SG = 0u;
const uint HALF = SG == 0u ? 32u : SG >> 1;

struct Span {
    uvec4 v;
    uvec4 s;
};

Span span(U128 b, uint o, uint nb, uint at) {
    Span r;
    if (SG == 0u) {
        r.v = uvec4(0u);
        r.s = uvec4(0u);
        return r;
    }
    uint i = gl_SubgroupInvocationID;
    r.v = b.v[o + min(2u * at + i, 2u * nb - 1u)];
    r.s = b.v[o + 2u * nb + min((at >> 1) + (i & ((SG >> 2) - 1u)), (nb >> 1) - 1u)];
    return r;
}

void ask(Span p, U128 b, uint o, uint nb, uint at, out uvec4 a, out uvec4 c, out vec2 e) {
    uint k = at & (HALF - 1u);
    uvec4 e4;
    if (SG == 0u) {
        a = same4(b, o + 2u * at);
        c = same4(b, o + 2u * at + 1u);
        e4 = same4(b, o + 2u * nb + (at >> 1));
    } else {
        a = subgroupBroadcast(p.v, 2u * k);
        c = subgroupBroadcast(p.v, 2u * k + 1u);
        e4 = subgroupBroadcast(p.s, k >> 1);
    }
    e = uintBitsToFloat((at & 1u) == 0u ? e4.xy : e4.zw);
}

int dot4(uint a, uint b) {
#ifdef LMX_NODOT8
    int ia = int(a);
    int ib = int(b);
    return bitfieldExtract(ia, 0, 8) * bitfieldExtract(ib, 0, 8)
         + bitfieldExtract(ia, 8, 8) * bitfieldExtract(ib, 8, 8)
         + bitfieldExtract(ia, 16, 8) * bitfieldExtract(ib, 16, 8)
         + bitfieldExtract(ia, 24, 8) * bitfieldExtract(ib, 24, 8);
#else
    return dotPacked4x8EXT(int(a), int(b));
#endif
}

uint bytes4(ivec4 q) {
    return (uint(q.x) & 255u) | ((uint(q.y) & 255u) << 8) | ((uint(q.z) & 255u) << 16) | (uint(q.w) << 24);
}