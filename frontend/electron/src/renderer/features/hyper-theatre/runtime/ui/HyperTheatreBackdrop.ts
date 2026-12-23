import type { HyperTheatreBackdrop } from '@shared/HyperTheatre/HyperTheatreContract';

/**
 * Living backdrops: one WebGL fragment shader per preset, drawn at half resolution and at most
 * 30 fps, paused while the page is hidden, a single still frame under reduced motion. Uniforms:
 * time, resolution, three world colours (bg, accent, accent-2), mood and dark. The element behind
 * the canvas carries a CSS gradient that is the fallback when WebGL is unavailable.
 */
export type HyperShaderPreset = Exclude<HyperTheatreBackdrop, 'none'>;

const VERTEX = `attribute vec2 a_pos;void main(){gl_Position=vec4(a_pos,0.0,1.0);}`;

const COMMON = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 u_res;uniform float u_time;uniform vec3 u_bg;uniform vec3 u_a;uniform vec3 u_b;uniform float u_mood;uniform float u_dark;
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.0-2.0*f);
 return mix(mix(hash(i),hash(i+vec2(1.0,0.0)),u.x),mix(hash(i+vec2(0.0,1.0)),hash(i+vec2(1.0,1.0)),u.x),u.y);}
const mat2 ROT=mat2(0.8,0.6,-0.6,0.8);
float fbm(vec2 p){float v=0.0,a=0.5;for(int i=0;i<5;i++){v+=a*noise(p);p=ROT*p*2.02+vec2(1.7,9.2);a*=0.5;}return v;}
float fbm3(vec2 p){float v=0.0,a=0.5;for(int i=0;i<3;i++){v+=a*noise(p);p=ROT*p*2.03+vec2(3.1,1.3);a*=0.5;}return v;}
vec3 finish(vec3 c){
 vec2 uv=gl_FragCoord.xy/u_res;vec2 q=uv-0.5;
 float vig=1.0-dot(q,q)*mix(0.10,0.55,u_dark);
 c*=mix(1.0,vig,0.9);
 c+=(hash(gl_FragCoord.xy+fract(u_time*7.0))-0.5)/160.0;
 return clamp(c,0.0,1.0);}
`;

const SHADERS: Record<HyperShaderPreset, string> = {
  // Slow curtains of light: luminous ribbons on dark, pastel veils on light.
  aurora: `${COMMON}
void main(){
 vec2 uv=gl_FragCoord.xy/u_res;float aspect=u_res.x/u_res.y;vec2 p=vec2(uv.x*aspect,uv.y);
 float t=u_time*(0.045+0.05*u_mood);
 float strength=mix(0.30,0.50,u_dark)*(0.75+0.5*u_mood);
 vec3 col=mix(u_bg,mix(u_bg,u_b,0.45),smoothstep(0.15,1.05,uv.y)*mix(0.10,0.16,u_dark));
 for(int i=0;i<3;i++){
  float fi=float(i);
  float wave=fbm3(vec2(p.x*0.55+fi*3.1+t*1.2,t*0.5+fi*1.7));
  float center=0.58+0.11*fi+0.42*(wave-0.5);
  float d=uv.y-center;
  float width=0.055+0.03*fi;
  float band=exp(-d*d/(width*width))*0.9+smoothstep(0.0,0.02,d)*exp(-d*4.5)*0.55*step(0.0,d);
  float rays=0.55+0.45*noise(vec2(p.x*(18.0+6.0*fi)+fi*7.0,t*1.6+fi));
  rays*=0.75+0.25*noise(vec2(p.x*3.0-t*2.0,fi));
  vec3 hue=mix(u_a,u_b,0.5+0.5*sin(p.x*1.4+t*2.3+fi*1.9));
  hue=mix(hue,vec3(1.0),0.12*u_dark);
  col=mix(col,hue,clamp(band*rays*strength*(1.0-0.22*fi),0.0,1.0));
 }
 float glow=exp(-pow(length((uv-vec2(0.5,1.05))*vec2(0.9,1.6)),2.0)*2.2);
 col=mix(col,mix(u_bg,u_a,0.55),glow*mix(0.10,0.22,u_dark)*(0.8+0.4*u_mood));
 gl_FragColor=vec4(finish(col),1.0);
}`,

  // Mesh gradient: four colour fields drifting on slow Lissajous paths over a warped plane.
  mesh: `${COMMON}
void main(){
 vec2 uv=gl_FragCoord.xy/u_res;float aspect=u_res.x/u_res.y;
 float t=u_time*(0.05+0.05*u_mood);
 vec2 p=vec2(uv.x*aspect,uv.y);
 p+=0.10*vec2(fbm3(p*1.6+t),fbm3(p*1.6-t+5.2))-0.05;
 float s=mix(0.55,0.32,u_dark)*(0.8+0.4*u_mood);
 vec3 lift=mix(vec3(1.0),u_bg,u_dark);
 vec3 A=mix(u_a,lift,mix(0.30,0.0,u_dark));
 vec3 B=mix(u_b,lift,mix(0.50,0.15,u_dark));
 vec3 P=mix(mix(u_a,vec3(1.0,0.62,0.66),0.45),lift,mix(0.35,0.1,u_dark));
 vec3 c1=mix(u_bg,A,s);vec3 c2=mix(u_bg,B,s*0.75);vec3 c3=mix(u_bg,P,s*0.9);vec3 c4=mix(u_bg,mix(A,lift,0.5),s*0.8);
 vec2 q1=vec2(aspect*(0.18+0.14*sin(t*1.10)),0.86+0.10*cos(t*0.90));
 vec2 q2=vec2(aspect*(0.88+0.10*cos(t*0.80+1.0)),0.72+0.16*sin(t*1.20+2.0));
 vec2 q3=vec2(aspect*(0.60+0.20*sin(t*0.70+4.0)),0.08+0.10*cos(t*1.00+1.0));
 vec2 q4=vec2(aspect*(0.08+0.10*cos(t*1.30+3.0)),0.18+0.14*sin(t*0.80+5.0));
 float r=0.20+0.06*u_mood;
 float w0=0.32;
 float w1=exp(-dot(p-q1,p-q1)/r);float w2=exp(-dot(p-q2,p-q2)/(r*1.1));
 float w3=exp(-dot(p-q3,p-q3)/(r*1.2));float w4=exp(-dot(p-q4,p-q4)/(r*0.8))*0.8;
 vec3 col=(u_bg*w0+c1*w1+c2*w2+c3*w3+c4*w4)/(w0+w1+w2+w3+w4);
 col=mix(col,u_bg,0.18*smoothstep(0.35,0.75,uv.y)*(1.0-u_dark*0.5));
 gl_FragColor=vec4(finish(col),1.0);
}`,

  // Paper and drafting film: low-frequency mottling and a drifting pool of light. Fine grain is CSS.
  grain: `${COMMON}
void main(){
 vec2 uv=gl_FragCoord.xy/u_res;float aspect=u_res.x/u_res.y;vec2 p=vec2(uv.x*aspect,uv.y);
 float t=u_time*0.03;
 float m=fbm(p*2.4+vec2(t,-t*0.6));float fibre=fbm3(vec2(p.x*9.0,p.y*1.3)+t*0.2);
 vec3 col=u_bg*(1.0+(m-0.5)*mix(0.055,0.09,u_dark)+(fibre-0.5)*0.02);
 vec2 c=vec2(aspect*(0.28+0.10*sin(t*2.1)),0.92+0.05*cos(t*1.7));
 float pool=exp(-dot(p-c,p-c)*1.6);
 col=mix(col,mix(u_bg,u_a,0.55),pool*mix(0.10,0.16,u_dark)*(0.6+0.8*u_mood));
 vec2 c2=vec2(aspect*(0.86+0.06*cos(t*1.3)),0.08);
 col=mix(col,mix(u_bg,u_b,0.5),exp(-dot(p-c2,p-c2)*2.2)*mix(0.06,0.10,u_dark)*(0.5+u_mood));
 gl_FragColor=vec4(finish(col),1.0);
}`,

  // Parallax star field with twinkle and a soft nebula; on light themes stars become colour specks.
  stars: `${COMMON}
void main(){
 vec2 uv=gl_FragCoord.xy/u_res;float aspect=u_res.x/u_res.y;vec2 p=vec2(uv.x*aspect,uv.y);
 float t=u_time;
 float n1=fbm(p*1.5+vec2(t*0.012,t*0.006));float n2=fbm(p*2.2-vec2(t*0.01,0.0)+4.0);
 float neb=mix(0.20,0.42,u_dark)*(0.7+0.6*u_mood);
 vec3 col=u_bg;
 col=mix(col,u_a,smoothstep(0.48,0.92,n1)*neb);
 col=mix(col,u_b,smoothstep(0.52,0.98,n2)*neb*0.9);
 for(int l=0;l<3;l++){
  float fl=float(l);
  float scale=(14.0+fl*12.0)*(u_res.y>700.0?1.0:0.8);
  vec2 g=p*scale+vec2(t*(0.10+0.16*fl)*(1.0+2.5*u_mood),t*0.02*fl);
  vec2 id=floor(g);vec2 f=fract(g)-0.5;
  float h=hash(id+fl*13.7);
  float on=step(mix(0.80,0.72,u_mood),h);
  vec2 o=(vec2(hash(id+1.3),hash(id+7.1))-0.5)*0.6;
  float d=length(f-o);
  float size=0.035+0.07*hash(id+3.3)+0.02*(2.0-fl);
  float tw=0.55+0.45*sin(t*(1.5+2.5*h)+h*40.0);
  float star=smoothstep(size,0.0,d)*tw*on;
  float halo=smoothstep(size*3.5,0.0,d)*0.25*tw*on*u_dark;
  vec3 sc=mix(mix(u_a,u_b,hash(id+9.0)),vec3(1.0),mix(0.0,0.55,u_dark));
  col=mix(col,sc,clamp((star+halo)*mix(0.55,1.0,u_dark)*(1.0-0.2*fl),0.0,1.0));
 }
 gl_FragColor=vec4(finish(col),1.0);
}`,

  // Layered hills: soft waves breathing at the bottom of the page, a warm sun or a moon above.
  waves: `${COMMON}
void main(){
 vec2 uv=gl_FragCoord.xy/u_res;float aspect=u_res.x/u_res.y;float x=uv.x*aspect;
 float t=u_time*(0.18+0.12*u_mood);
 vec3 col=mix(u_bg,mix(u_bg,u_b,0.35),smoothstep(0.35,1.0,uv.y)*mix(0.10,0.14,u_dark));
 vec2 sun=vec2(aspect*0.82,0.86);
 float sd=length(vec2(x,uv.y)-sun);
 col=mix(col,mix(u_bg,mix(u_a,vec3(1.0,0.92,0.75),0.5),0.6),exp(-sd*sd*18.0)*mix(0.18,0.20,u_dark));
 col=mix(col,mix(u_bg,vec3(1.0),0.5),smoothstep(0.075,0.03,sd)*mix(0.05,0.07,u_dark));
 float amp=0.022+0.022*u_mood;
 for(int i=0;i<4;i++){
  float fi=float(i);
  float base=0.30-fi*0.07;
  float y=base+amp*(1.0+fi*0.4)*sin(x*(1.6+fi*0.7)+t*(0.6+0.25*fi)+fi*1.7)
         +0.035*(fbm3(vec2(x*(0.9+fi*0.3)+fi*4.0+t*0.15,fi))-0.5)*2.0;
  float edge=smoothstep(y+0.0035,y-0.0035,uv.y);
  float depth=(fi+1.0)/4.0;
  vec3 tone=mix(u_a,u_b,0.25+0.2*sin(fi*2.0));
  vec3 layer=mix(u_bg,tone,mix(0.10,0.18,u_dark)+depth*mix(0.20,0.26,u_dark));
  layer*=1.0-0.12*smoothstep(y,y-0.18,uv.y)*u_dark;
  layer=mix(layer,mix(layer,vec3(1.0),0.25),smoothstep(y-0.012,y,uv.y)*0.35*(1.0-u_dark));
  col=mix(col,layer,edge);
 }
 gl_FragColor=vec4(finish(col),1.0);
}`,
};

let probe: CanvasRenderingContext2D | null | undefined;

/** Resolve any CSS colour (oklch tokens included) to linear-free sRGB 0..1 via a 1×1 canvas. */
export function hyperCssRgb(value: string, fallback: [number, number, number]): [number, number, number] {
  if (probe === undefined) {
    try { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1; probe = canvas.getContext('2d', { willReadFrequently: true }); } catch { probe = null; }
  }
  if (!probe || !value) return fallback;
  try {
    probe.clearRect(0, 0, 1, 1);
    probe.fillStyle = '#000';
    probe.fillStyle = value;
    probe.fillRect(0, 0, 1, 1);
    const data = probe.getImageData(0, 0, 1, 1).data;
    return [data[0] / 255, data[1] / 255, data[2] / 255];
  } catch { return fallback; }
}

export interface HyperBackdropColors { bg: [number, number, number]; a: [number, number, number]; b: [number, number, number]; dark: boolean }

export function hyperReadColors(element: Element): HyperBackdropColors {
  const style = getComputedStyle(element);
  const read = (name: string, fallback: [number, number, number]) => hyperCssRgb(style.getPropertyValue(name).trim(), fallback);
  const bg = read('--hy-bg', [0.97, 0.96, 0.94]);
  const luminance = 0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2];
  return { bg, a: read('--hy-accent', [0.75, 0.35, 0.2]), b: read('--hy-accent-2', [0.7, 0.55, 0.15]), dark: luminance < 0.4 };
}

/** Owns one WebGL context on a canvas. Returns undefined when WebGL is unavailable. */
export function hyperCreateBackdrop(canvas: HTMLCanvasElement, preset: HyperShaderPreset, seed: number) {
  let gl: WebGLRenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, powerPreference: 'low-power', preserveDrawingBuffer: false }) as WebGLRenderingContext | null;
  } catch { gl = null; }
  if (!gl) return;
  const context = gl;
  const compile = (type: number, source: string) => {
    const shader = context.createShader(type)!;
    context.shaderSource(shader, source);
    context.compileShader(shader);
    if (!context.getShaderParameter(shader, context.COMPILE_STATUS)) throw new Error(context.getShaderInfoLog(shader) ?? 'shader');
    return shader;
  };
  let program: WebGLProgram;
  try {
    program = context.createProgram()!;
    context.attachShader(program, compile(context.VERTEX_SHADER, VERTEX));
    context.attachShader(program, compile(context.FRAGMENT_SHADER, SHADERS[preset]));
    context.linkProgram(program);
    if (!context.getProgramParameter(program, context.LINK_STATUS)) throw new Error(context.getProgramInfoLog(program) ?? 'link');
  } catch { return; }
  context.useProgram(program);
  const buffer = context.createBuffer();
  context.bindBuffer(context.ARRAY_BUFFER, buffer);
  context.bufferData(context.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), context.STATIC_DRAW);
  const position = context.getAttribLocation(program, 'a_pos');
  context.enableVertexAttribArray(position);
  context.vertexAttribPointer(position, 2, context.FLOAT, false, 0, 0);
  const uniform = (name: string) => context.getUniformLocation(program, name);
  const u = { res: uniform('u_res'), time: uniform('u_time'), bg: uniform('u_bg'), a: uniform('u_a'), b: uniform('u_b'), mood: uniform('u_mood'), dark: uniform('u_dark') };

  let colors: HyperBackdropColors | undefined;
  let mood = 0.5, target = 0.5, frame = 0, last = 0, running = false, lost = false, drawn = false;
  const started = performance.now();
  const reduced = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : undefined;
  const onFirstFrame = new Set<() => void>();

  const resize = () => {
    const scale = Math.min(window.devicePixelRatio || 1, 2) * 0.5;
    const width = Math.max(1, Math.round(canvas.clientWidth * scale)), height = Math.max(1, Math.round(canvas.clientHeight * scale));
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  };

  const draw = (now: number) => {
    if (lost || !colors) return;
    resize();
    context.viewport(0, 0, canvas.width, canvas.height);
    const time = seed + (reduced?.matches ? 0 : (now - started) / 1000);
    context.uniform2f(u.res, canvas.width, canvas.height);
    context.uniform1f(u.time, time);
    context.uniform3fv(u.bg, colors.bg); context.uniform3fv(u.a, colors.a); context.uniform3fv(u.b, colors.b);
    context.uniform1f(u.mood, mood);
    context.uniform1f(u.dark, colors.dark ? 1 : 0);
    context.drawArrays(context.TRIANGLES, 0, 3);
    if (!drawn) { drawn = true; for (const callback of onFirstFrame) callback(); }
  };

  const tick = (now: number) => {
    frame = 0;
    if (!running) return;
    if (now - last >= 32) {
      const step = Math.min(1, (now - last) / 1000) || 0.033;
      last = now;
      mood += (target - mood) * Math.min(1, step * 2.2);
      draw(now);
    }
    frame = requestAnimationFrame(tick);
  };

  const shouldRun = () => !lost && !document.hidden && !reduced?.matches;
  const sync = () => {
    if (shouldRun()) { if (!running) { running = true; last = 0; frame = requestAnimationFrame(tick); } }
    else { running = false; if (frame) cancelAnimationFrame(frame); frame = 0; draw(performance.now()); }
  };
  const onVisibility = () => sync();
  const onLost = (event: Event) => { event.preventDefault(); lost = true; sync(); canvas.dataset.live = ''; };
  const onRestored = () => { lost = false; sync(); };
  const onResize = () => { if (!running) draw(performance.now()); };
  document.addEventListener('visibilitychange', onVisibility);
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);
  window.addEventListener('resize', onResize);
  reduced?.addEventListener?.('change', sync);

  return {
    setColors(next: HyperBackdropColors) { colors = next; if (!running) draw(performance.now()); sync(); },
    setMood(value: number) { target = Math.max(0, Math.min(1, value)); if (!running) { mood = target; draw(performance.now()); } },
    onFirstFrame(callback: () => void) { if (drawn) callback(); else onFirstFrame.add(callback); },
    destroy() {
      running = false; if (frame) cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', onVisibility);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      window.removeEventListener('resize', onResize);
      reduced?.removeEventListener?.('change', sync);
      try { context.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* already gone */ }
    },
  };
}
