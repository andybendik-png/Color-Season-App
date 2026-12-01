/** WebGL2 renderer: the same maths as spectral.ts (coefficient texel fetch + trilinear, 31-band integration, CAT16 delta, grey-axis gamut compression). */
import { BANDS, M_SRGB_INV, jhCoefficients, lightSetup, type IlluminantId } from './spectral';
import { JH_GRID } from './spectralData';

const VS = `#version 300 es
in vec2 p; out vec2 uv; void main(){ uv = p*0.5+0.5; uv.y = 1.0-uv.y; gl_Position = vec4(p,0.,1.); }`;
const FS = `#version 300 es
precision highp float; precision highp sampler3D;
uniform sampler2D img; uniform sampler3D coef; uniform float split;
uniform vec3 wL[${BANDS}]; uniform vec3 wR[${BANDS}]; uniform vec3 wD[${BANDS}]; uniform mat3 catL; uniform mat3 catR; uniform float idL; uniform float idR; uniform mat3 mInv;
in vec2 uv; out vec4 o;
const float G = ${JH_GRID}.0;
vec3 enc(vec3 l){ return mix(12.92*l, 1.055*pow(max(l,vec3(0.0)), vec3(1.0/2.4))-0.055, step(vec3(0.0031308), l)); }
vec3 dec(vec3 e){ return mix(e/12.92, pow((e+0.055)/1.055, vec3(2.4)), step(vec3(0.04045), e)); }
vec3 sampleCoef(vec3 e){
  vec3 p = clamp(e,0.,1.)*(G-1.0); vec3 i0 = min(floor(p), vec3(G-2.0)); vec3 f = p-i0; vec3 r = vec3(0.0);
  for(int c=0;c<8;c++){ ivec3 d = ivec3(c&1,(c>>1)&1,(c>>2)&1); vec3 w3 = mix(1.0-f, f, vec3(d)); float w = w3.x*w3.y*w3.z;
    r += w*texelFetch(coef, ivec3(i0.zyx)+d.zyx, 0).rgb; } return r; }
vec3 relight(vec3 e, bool left){
  float id = left? idL : idR; vec3 lin = dec(e); if(id < 0.5) return lin;
  vec3 c = sampleCoef(e), xi = vec3(0.0), xd = vec3(0.0);
  for(int k=0;k<${BANDS};k++){ float l = float(k)/${BANDS - 1}.0; float x = c.x*l*l + c.y*l + c.z; float R = 0.5 + x/(2.0*sqrt(1.0+x*x));
    xi += R*(left? wL[k] : wR[k]); xd += R*wD[k]; }
  vec3 a = (left? catL : catR)*xi; return lin + mInv*(a-xd); }
vec3 compress(vec3 p){ float y = clamp(dot(p, vec3(0.2126729,0.7151522,0.072175)),0.,1.); float t = 1.0;
  for(int i=0;i<3;i++){ float v=p[i], dv=v-y; if(v>1.0 && dv>0.0) t=min(t,(1.0-y)/dv); else if(v<0.0 && dv<0.0) t=min(t,(0.0-y)/dv); }
  return clamp(vec3(y)+t*(p-vec3(y)), 0.0, 1.0); }
void main(){ vec3 e = texture(img, uv).rgb; bool left = uv.x < split; vec3 l = relight(e, left); vec3 g = (left? idL : idR) < 0.5 ? l : compress(l);
  vec3 outc = enc(g); if(abs(uv.x-split) < 0.0015) outc = vec3(1.0); o = vec4(outc, 1.0); }`;

const ID_ORDER: IlluminantId[] = ['D65', 'A', 'LED-B3', 'D50'];
const flat3 = (w: Float64Array) => Float32Array.from(w);
const mat3 = (m: number[]) => new Float32Array([m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]); // row-major -> GLSL column-major
void ID_ORDER;

export class LightingGL {
  gl: WebGL2RenderingContext; private prog: WebGLProgram; private tex: WebGLTexture; private coef: WebGLTexture; w = 0; h = 0;
  constructor(public canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, antialias: false }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    const sh = (t: number, s: string) => { const x = gl.createShader(t)!; gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x) ?? 'shader'); return x; };
    const p = gl.createProgram()!; gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
    this.prog = p; gl.useProgram(p);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(p, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    // coefficients: RGB32F 3D texture, NEAREST (trilinear done in-shader so no float-linear extension is needed)
    this.coef = gl.createTexture()!; gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_3D, this.coef);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    // texture axes: x = fastest index = B, y = G, z = R (data order R slowest..B fastest); shader is told so via swizzle below
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB32F, JH_GRID, JH_GRID, JH_GRID, 0, gl.RGB, gl.FLOAT, jhCoefficients());
    this.tex = gl.createTexture()!;
    gl.uniform1i(gl.getUniformLocation(p, 'img'), 0); gl.uniform1i(gl.getUniformLocation(p, 'coef'), 1);
  }
  setImage(img: ImageData | ImageBitmap | HTMLCanvasElement, w: number, h: number) {
    const gl = this.gl; this.w = w; this.h = h; this.canvas.width = w; this.canvas.height = h;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img as TexImageSource);
  }
  /** Left of `split` (0..1) is lit by `left`, the rest by `right`. split>=1 shows only the left light. */
  render(left: { id: IlluminantId; D: number }, right: { id: IlluminantId; D: number }, split = 1.01) {
    const gl = this.gl, p = this.prog, L = lightSetup(left.id, left.D), R = lightSetup(right.id, right.D), u = (n: string) => gl.getUniformLocation(p, n);
    gl.viewport(0, 0, this.w, this.h); gl.useProgram(p);
    gl.uniform3fv(u('wL'), flat3(L.weights)); gl.uniform3fv(u('wR'), flat3(R.weights)); gl.uniform3fv(u('wD'), flat3(L.weightsD65));
    gl.uniformMatrix3fv(u('catL'), false, mat3(L.cat)); gl.uniformMatrix3fv(u('catR'), false, mat3(R.cat)); gl.uniformMatrix3fv(u('mInv'), false, mat3(M_SRGB_INV));
    gl.uniform1f(u('idL'), left.id === 'D65' ? 0 : 1); gl.uniform1f(u('idR'), right.id === 'D65' ? 0 : 1); gl.uniform1f(u('split'), split);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  readPixels(): Uint8Array { const o = new Uint8Array(this.w * this.h * 4); this.gl.readPixels(0, 0, this.w, this.h, this.gl.RGBA, this.gl.UNSIGNED_BYTE, o); return o; }
}
