// Port of static/js/aurora-scene.js. One thread per column computes the
// structure of all three curtains. No per-pixel noise or trigonometry.
#include <metal_stdlib>
using namespace metal;

struct Scene {
    float4 view;   // landscape span, left edge, physical width and height
    float4 motion; // elapsed seconds, pointer, column count
};
struct Ray { float4 shape; float4 dye; };
struct Star { float4 position; float4 style; };

constant float4 ribbons[3] = {
    float4(660,-435,.45,1.15),float4(625,-293,1.34,1.4),float4(825,-480,.35,.68)
};
constant float powers[3] = {1,.64,.89};
constant float3 hues[12] = {
    float3(109,99,255), float3(197,99,255), float3(120,93,255), float3(31,220,255),
    float3(171,122,255),float3(116,115,255),float3(74,128,255), float3(45,245,211),
    float3(97,105,255), float3(210,86,255), float3(255,97,172),float3(32,219,255)
};

inline float grain(float x,constant float *values) {
    const int n = int(floor(x));
    const float t = fract(x);
    return mix(values[n & 4095],values[(n+1) & 4095],t*t*(3-2*t));
}

kernel void buildColumns(constant Scene &s [[buffer(0)]],
                         device Ray *out [[buffer(1)]],
                         constant float *table [[buffer(2)]],
                         uint i [[thread_position_in_grid]]) {
    const uint width = uint(s.motion.w);
    if (i >= width) return;
    const float time = s.motion.x * .85;
    const float x0 = s.view.y - 74 + float(i) / float(width) * (s.view.x + 148);
    for (uint band=0;band<3;++band) {
        const float4 curve = ribbons[band];
        const float phase = curve.z, offset = phase * 1827, sweep = time*.19 + phase*5;
        float x = x0, y = 0;
        for (uint k=0;k<3;++k) {
            const float t = x/1480;
            y = curve.x + curve.y*t + sin(7.7*t+phase)*121 + sin(14.2*t+phase)*56 + cos(23*t)*17;
            x = x0 + (y-512)*.135;
        }
        const float p = x + offset, u = p + time*6 + 23*sin(.012*p+sweep);
        const float fold = grain(.018*u,table) + .35*grain(.049*u,table) + .11*grain(.11*u,table);
        const float bottom = y + 12*sin(x*.012+sweep) + 6*sin(x*.031-.68*sweep) + 4.5*fold;
        const float stream = u + 5*fold + 4*sin(x*.046-time*.23);
        const float silk = .51*grain(stream*.14,table) + .35*grain(stream*.37,table) + .14*grain(stream*.77,table);
        const float pulse = .5+.5*cos(.013*x-time*.46+1.6*grain(.004*p,table)+offset);
        const float falloff = 1 - .62*saturate((x-1350)/300);
        const float strength = powers[band] * falloff * (.72+.35*pulse+.22*fold+.085*sin(x*.009+time*.45));
        const float shaft = .45+.30*silk+.13*grain(.077*u,table)+.29*max(0.f,silk)*max(0.f,silk);
        const float light = .087 + pulse*pulse*pulse*pulse*.21 + .075*fold;
        const float extent = curve.w * (232+31*sin(.021*x+sweep)+65*sin(x*.005)+41*fold+38*silk);
        const float hue = x/1480+.035*sin(sweep+x*.006)+.016*fold;
        const int zone = hue < .37 ? 0 : hue < .65 ? 1 : 2;
        const float t = saturate(zone == 0 ? (hue-.105)/.265 : zone == 1 ? (hue-.37)/.28 : (hue-.65)/.155);
        const int first = int(band)*4+zone;
        const float3 dye = mix(hues[first],hues[first+1],t*t*(3-2*t));
        device Ray &column = out[band*width+i];
        column.shape = float4(bottom,660/extent,shaft,light);
        column.dye = float4(dye,49.f)*(strength/255);
    }
}

vertex float4 fullScreen(uint i [[vertex_id]]) {
    const float2 corner = float2(float((i<<1)&2), float(i&2));
    return float4(corner*2-1,0,1);
}

constexpr sampler linearSampler(coord::normalized, address::clamp_to_edge, filter::linear);
fragment float4 skyColor(float4 position [[position]], constant Scene &s [[buffer(0)]],
                         const device Ray *columns [[buffer(1)]],constant float4 *profile [[buffer(2)]],
                         texture2d<float> sky [[texture(0)]],texture2d<float> forest [[texture(1)]]) {
    const float2 uv = position.xy / s.view.zw;
    const float x = uv.x*s.view.x, y = uv.y*1024;
    const float2 art = float2((x+s.view.y+320)/2120,uv.y);
    const float3 base = sky.sample(linearSampler,art).rgb;
    const int count = int(s.motion.w);
    const float strip = saturate((x+74-(y-512)*.135)/(s.view.x+148)) * float(count-1);
    const int index = int(strip);
    float3 sum = 0;
    for (int band=0;band<3;++band) {
        const int n = index+band*count;
        const int right = min(index+1,count-1)+band*count;
        const float4 curve = mix(columns[n].shape,columns[right].shape,fract(strip));
        const float4 color = mix(columns[n].dye,columns[right].dye,fract(strip));
        const float z = 192+(curve.x-y)*curve.y;
        if (z < 0 || z >= 1023) continue;
        const int k = int(z);
        const float3 factors = mix(profile[k].xyz,profile[k+1].xyz,fract(z));
        const float rim = factors.z*curve.w;
        sum += color.rgb*(.42*factors.x + curve.z*factors.y + rim) + color.w*rim;
    }
    float3 result = base+(1-base)*saturate(sum);
    if (art.y > .58) {
        const float4 trees = forest.sample(linearSampler,float2(art.x,(art.y-.58)/.42));
        result = trees.rgb + result*(1-trees.a);
    }
    return float4(result,1);
}

struct Sprite {
    float4 position [[position]];
    float2 uv;
    float2 landscape;
    float alpha;
};
vertex Sprite twinkle(uint i [[vertex_id]],uint index [[instance_id]],
                      constant Scene &s [[buffer(0)]], const device Star *stars [[buffer(1)]]) {
    const Star v = stars[index];
    const float2 quad = float2(float(i&1),float(i>>1));
    const float phase = v.position.w + v.style.x*s.motion.x;
    const float pulse = .5+.32*sin(phase)+.18*sin(phase*1.73+v.position.w);
    const float2 scale = s.view.zw / float2(s.view.x,1024);
    const float unit = sqrt(scale.x*scale.y);
    const float size = max(6.f,v.position.z*unit)*(.89+.23*pulse);
    const float2 shift = v.style.y*min(unit,s.view.z/1000)*s.motion.yz*float2(1,.68);
    const float2 local = (v.position.xy-float2(s.view.y,0))*scale - shift + size*(quad-.5);
    const float2 uv = local / s.view.zw;
    Sprite result;
    result.position = float4(2*uv.x-1,1-2*uv.y,0,1);
    result.landscape = float2((uv.x*s.view.x+s.view.y+320)/2120,(uv.y-.58)/.42);
    result.alpha = min(1.f,(v.style.w > 0 ? .48f : .25f) + pulse*.66f);
    result.uv = (v.style.zw+quad)/float2(4,3);
    return result;
}
fragment float4 starColor(Sprite v [[stage_in]],texture2d<float> atlas [[texture(0)]],
                          texture2d<float> forest [[texture(1)]]) {
    float amount = v.alpha;
    if (v.landscape.y > 0) amount *= 1-forest.sample(linearSampler,v.landscape).a;
    return atlas.sample(linearSampler,v.uv)*amount;
}
