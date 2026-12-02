export const NUM_POINTS = 32;

const vertexShaderSource = `
  attribute vec2 a_position;
  void main() {
    gl_Position = vec4(a_position, 0.0, 1.0);
  }
`;

const fragmentShaderSource = `
  precision highp float;
  uniform vec2 u_resolution;
  uniform vec2 u_center;
  uniform float u_dpr;
  uniform float u_radius;
  uniform float u_lightAngle;
  uniform float u_nodes[32];

  void main() {
    vec2 pixel = vec2(gl_FragCoord.x, u_resolution.y - gl_FragCoord.y) / u_dpr;
    vec2 delta = pixel - u_center;
    float dist = length(delta);
    float nodePosition = mod(atan(delta.y, delta.x) + 6.28318530718, 6.28318530718)
      * (32.0 / 6.28318530718);
    float offset = 0.0;
    for (int i = 0; i < 32; i++) {
      float difference = abs(nodePosition - float(i));
      difference = min(difference, 32.0 - difference);
      offset += u_nodes[i] * max(0.0, 1.0 - difference);
    }

    float r = u_radius * (1.0 + offset);
    float normDist = dist / r;
    float edgeDistance = normDist - 1.0;
    float aa = 1.5 / (u_radius * u_dpr);
    float inside = 1.0 - smoothstep(-aa, aa, edgeDistance);
    vec2 direction = dist > 0.0 ? delta / dist : vec2(0.0);

    float z = sqrt(max(0.0, 1.0 - pow(min(normDist, 1.0), 2.2)));
    vec3 normal = normalize(vec3(direction * pow(min(normDist, 1.0), 1.2), z));
    vec2 lightDirection = vec2(cos(u_lightAngle), sin(u_lightAngle));
    vec3 light = normalize(vec3(lightDirection, 0.55));
    float fresnel = pow(1.0 - z, 2.4);
    float spec = pow(max(dot(normal, light), 0.0), 90.0)
      * smoothstep(0.1, 0.3, normDist);
    float rimSpec = pow(max(dot(direction, -lightDirection), 0.0), 5.0)
      * smoothstep(0.6, 1.0, normDist) * z;

    float glassAlpha = fresnel * 0.72;
    float meniscus = smoothstep(0.8, 0.9, normDist)
      * (1.0 - smoothstep(0.94, 0.99, normDist)) * 0.55;
    float specAlpha = min(0.85, spec * 0.85 + rimSpec * 0.45);
    float highlightAlpha = meniscus + specAlpha * (1.0 - meniscus);
    float innerAlpha = glassAlpha + highlightAlpha * (1.0 - glassAlpha);
    vec3 innerColor = vec3(4.0, 14.0, 24.0) / 255.0 * glassAlpha
      + (vec3(210.0, 245.0, 255.0) / 255.0 * meniscus
      + vec3(1.0, 0.99, 0.96) * specAlpha * (1.0 - meniscus)) * (1.0 - glassAlpha);

    float shadow = exp(-pow((edgeDistance - 0.045) / 0.085, 2.0)) * 0.62;
    float caustic = exp(-pow((edgeDistance - 0.12) / 0.055, 2.0))
      * (0.25 + 0.75 * pow(max(dot(direction, -lightDirection), 0.0), 2.0)) * 0.48;
    float outerAlpha = shadow + caustic * (1.0 - shadow);
    vec3 outerColor = vec3(0.02, 0.04, 0.07) * shadow
      + vec3(1.0, 0.98, 0.9) * caustic * (1.0 - shadow);

    gl_FragColor = vec4(mix(outerColor, innerColor, inside), mix(outerAlpha, innerAlpha, inside));
  }
`;

export function createSprytoLupaOptics(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true });
  if (!gl) throw new Error('WebGL nie jest dostępny.');

  const compileShader = (type: number, source: string) => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error('Nie można utworzyć shadera WebGL.');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const error = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(`Nie można skompilować shadera WebGL: ${error}`);
    }
    return shader;
  };

  const vertex = compileShader(gl.VERTEX_SHADER, vertexShaderSource);
  let fragment: WebGLShader;
  try {
    fragment = compileShader(gl.FRAGMENT_SHADER, fragmentShaderSource);
  } catch (error) {
    gl.deleteShader(vertex);
    throw error;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    throw new Error('Nie można utworzyć programu WebGL.');
  }
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const error = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`Nie można połączyć programu WebGL: ${error}`);
  }

  const buffer = gl.createBuffer();
  if (!buffer) {
    gl.deleteProgram(program);
    throw new Error('Nie można utworzyć bufora WebGL.');
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.useProgram(program);
  const position = gl.getAttribLocation(program, 'a_position');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);

  const resolution = gl.getUniformLocation(program, 'u_resolution');
  const center = gl.getUniformLocation(program, 'u_center');
  const dprUniform = gl.getUniformLocation(program, 'u_dpr');
  const radius = gl.getUniformLocation(program, 'u_radius');
  const lightAngle = gl.getUniformLocation(program, 'u_lightAngle');
  const nodesUniform = gl.getUniformLocation(program, 'u_nodes[0]');

  return {
    render(x: number, y: number, r: number, angle: number, nodes: Float32Array, width: number, height: number) {
      const dpr = window.devicePixelRatio || 1;
      const pixelWidth = Math.max(1, Math.round(width * dpr));
      const pixelHeight = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      gl.viewport(0, 0, pixelWidth, pixelHeight);
      gl.disable(gl.SCISSOR_TEST);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(program);
      gl.uniform2f(resolution, pixelWidth, pixelHeight);
      gl.uniform2f(center, x, y);
      gl.uniform1f(dprUniform, dpr);
      gl.uniform1f(radius, r);
      gl.uniform1f(lightAngle, angle);
      gl.uniform1fv(nodesUniform, nodes);

      const extent = r * 1.6;
      const left = Math.max(0, Math.floor((x - extent) * dpr));
      const bottom = Math.max(0, Math.floor((height - y - extent) * dpr));
      const right = Math.min(pixelWidth, Math.ceil((x + extent) * dpr));
      const top = Math.min(pixelHeight, Math.ceil((height - y + extent) * dpr));
      if (right > left && top > bottom) {
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(left, bottom, right - left, top - bottom);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    },
    dispose() {
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    },
  };
}
