import React, { useState, useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  Box, Upload, Play, CheckCircle2, Flame, History, BarChart3, Eye, RotateCcw, ZoomIn, Move, Download
} from 'lucide-react';
import {
  ResponsiveContainer, LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend
} from 'recharts';
import { api } from '../api/client';
import LoadingSpinner from './LoadingSpinner';

function tempToColor(t, tMin = 20, tMax = 100) {
  const u = Math.max(0, Math.min(1, (t - tMin) / Math.max(1e-6, tMax - tMin)));
  const c = new THREE.Color();
  c.setHSL((1 - u) * 0.66, 0.92, 0.50);
  return c;
}

function parseAsciiStlVertices(stlText) {
  if (!stlText) return new Float32Array(0);
  const verts = [];
  const lines = stlText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('vertex ')) {
      const parts = line.split(/\s+/);
      if (parts.length >= 4) {
        verts.push(parseFloat(parts[1]), parseFloat(parts[2]), parseFloat(parts[3]));
      }
    }
  }
  return new Float32Array(verts);
}

function normalizeStlBufferToAscii(buffer, label = 'custom') {
  const bytes = new Uint8Array(buffer);
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  // Check if genuinely ASCII STL (no null bytes and contains facet/vertex keywords)
  const hasNull = bytes.slice(0, Math.min(512, bytes.length)).some((b) => b === 0);
  if (!hasNull && /^\s*solid/i.test(text) && text.includes('vertex')) {
    return text;
  }
  // Parse Binary STL (80-byte header + uint32 triangle count + N * 50 bytes)
  if (bytes.byteLength < 84) {
    throw new Error('Uploaded file is too small to be a valid STL.');
  }
  const view = new DataView(buffer);
  const triCount = view.getUint32(80, true);
  if (triCount === 0 || 84 + triCount * 50 > bytes.byteLength) {
    return text; // Fallback to backend parser
  }
  const lines = [`solid ${label.replace(/\s+/g, '_')}`];
  let offset = 84;
  for (let i = 0; i < triCount; i++) {
    const nx = view.getFloat32(offset, true);
    const ny = view.getFloat32(offset + 4, true);
    const nz = view.getFloat32(offset + 8, true);
    lines.push(`  facet normal ${nx} ${ny} ${nz}`);
    lines.push('    outer loop');
    for (let v = 0; v < 3; v++) {
      const vo = offset + 12 + v * 12;
      lines.push(`      vertex ${view.getFloat32(vo, true)} ${view.getFloat32(vo + 4, true)} ${view.getFloat32(vo + 8, true)}`);
    }
    lines.push('    endloop');
    lines.push('  endfacet');
    offset += 50;
  }
  lines.push(`endsolid ${label.replace(/\s+/g, '_')}`);
  return lines.join('\n');
}

function ColorBar({ tMin = 20, tMax = 100 }) {
  const mid = (tMin + tMax) / 2;
  return (
    <div className="flex flex-col items-center justify-between h-full py-2 px-1 text-[10px] font-mono text-slate-300 select-none">
      <span>{tMax.toFixed(1)}</span>
      <div
        className="w-3.5 flex-1 my-1 rounded-[2px] border border-slate-600"
        style={{
          background: 'linear-gradient(to bottom, #ef4444, #f59e0b, #22c55e, #06b6d4, #3b82f6)'
        }}
      />
      <span>{mid.toFixed(1)}</span>
      <div className="h-1" />
      <span>{tMin.toFixed(1)}</span>
    </div>
  );
}

function STLMesh3DViewer({ stlText, voxels, solverField, mode = 'thermal', tMin = 20, tMax = 100, sizeMm = [40, 40, 40], height = 300, showControlsBar = false }) {
  const mountRef = useRef(null);
  const ctrlRef = useRef(null);
  const camRef = useRef(null);

  useEffect(() => {
    const container = mountRef.current;
    if (!container || !stlText) return;

    const rawVerts = parseAsciiStlVertices(stlText);
    if (rawVerts.length === 0) return;

    const width = container.clientWidth || 460;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b1320);

    const maxDim = Math.max(...sizeMm, 40);
    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 1000);
    camera.position.set(maxDim * 1.45, -maxDim * 1.35, maxDim * 1.15);
    camera.up.set(0, 0, 1);
    camRef.current = camera;

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    ctrlRef.current = controls;

    const grid = new THREE.GridHelper(maxDim * 2.2, 14, 0x26354a, 0x162233);
    grid.rotation.x = Math.PI / 2;
    scene.add(grid);

    scene.add(new THREE.AmbientLight(0xffffff, 0.8));
    const d1 = new THREE.DirectionalLight(0xffffff, 0.75);
    d1.position.set(70, -50, 90);
    scene.add(d1);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(rawVerts, 3));
    geo.computeBoundingBox();
    const center = new THREE.Vector3();
    geo.boundingBox.getCenter(center);

    // Compute per-vertex color from nearest voxel temperature
    const colors = new Float32Array(rawVerts.length);
    if (mode === 'thermal' && voxels && voxels.length > 0) {
      for (let i = 0; i < rawVerts.length; i += 3) {
        const vx = rawVerts[i], vy = rawVerts[i + 1], vz = rawVerts[i + 2];
        let bestDist = Infinity;
        let bestT = (tMin + tMax) / 2;
        for (let j = 0; j < voxels.length; j++) {
          const v = voxels[j];
          const dx = vx - v.x, dy = vy - v.y, dz = vz - v.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bestDist) {
            bestDist = d2;
            bestT = solverField === 'Direct' ? v.T_direct : solverField === 'GMRES(30)' ? v.T_gmres : v.T_cg;
          }
        }
        const c = tempToColor(bestT, tMin, tMax);
        colors[i] = c.r; colors[i + 1] = c.g; colors[i + 2] = c.b;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }

    geo.translate(-center.x, -center.y, -center.z);
    geo.computeVertexNormals();

    const mat = new THREE.MeshPhongMaterial({
      color: mode === 'original' ? 0x60a5fa : 0xffffff,
      vertexColors: mode === 'thermal' && voxels && voxels.length > 0,
      shininess: 35,
      flatShading: true
    });
    const mesh = new THREE.Mesh(geo, mat);
    scene.add(mesh);

    const wire = new THREE.LineSegments(
      new THREE.WireframeGeometry(geo),
      new THREE.LineBasicMaterial({ color: 0xffffff, opacity: 0.14, transparent: true })
    );
    scene.add(wire);

    let animId;
    const animate = () => {
      animId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(animId);
      controls.dispose();
      geo.dispose();
      mat.dispose();
      renderer.dispose();
    };
  }, [stlText, voxels, solverField, mode, tMin, tMax, sizeMm, height]);

  const handleFitView = () => {
    const maxDim = Math.max(...sizeMm, 40);
    if (camRef.current && ctrlRef.current) {
      camRef.current.position.set(maxDim * 1.45, -maxDim * 1.35, maxDim * 1.15);
      ctrlRef.current.target.set(0, 0, 0);
      ctrlRef.current.update();
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex rounded-[4px] overflow-hidden border bg-[#0b1320]" style={{ borderColor: 'var(--border)', height }}>
        <div ref={mountRef} className="flex-1 h-full" />
        {mode === 'thermal' && <ColorBar tMin={tMin} tMax={tMax} />}
      </div>
      {showControlsBar && (
        <div className="grid grid-cols-4 gap-2 text-[11px] font-mono">
          <button onClick={handleFitView} className="py-1.5 px-2 rounded-[4px] border flex items-center justify-center gap-1" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
            <RotateCcw className="w-3 h-3" /> Rotate (Drag)
          </button>
          <button onClick={handleFitView} className="py-1.5 px-2 rounded-[4px] border flex items-center justify-center gap-1" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
            <Move className="w-3 h-3" /> Pan (Right-Drag)
          </button>
          <button onClick={() => { if (camRef.current) camRef.current.position.multiplyScalar(0.85); }} className="py-1.5 px-2 rounded-[4px] border flex items-center justify-center gap-1" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
            <ZoomIn className="w-3 h-3" /> Zoom In
          </button>
          <button onClick={handleFitView} className="py-1.5 px-2 rounded-[4px] border flex items-center justify-center gap-1" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
            Fit to View
          </button>
        </div>
      )}
    </div>
  );
}

function Voxel3DViewer({ voxels, solverField, tMin, tMax, sizeMm }) {
  const mountRef = useRef(null);

  useEffect(() => {
    const container = mountRef.current;
    if (!container || !voxels || voxels.length === 0) return;

    const width = container.clientWidth || 520;
    const height = 280;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b1320);

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 1000);
    const maxDim = Math.max(...(sizeMm || [40, 40, 40]));
    camera.position.set(maxDim * 1.4, -maxDim * 1.3, maxDim * 1.1);
    camera.up.set(0, 0, 1);

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;

    const grid = new THREE.GridHelper(maxDim * 2, 12, 0x26354a, 0x162233);
    grid.rotation.x = Math.PI / 2;
    scene.add(grid);

    scene.add(new THREE.AmbientLight(0xffffff, 0.75));
    const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
    dirLight.position.set(60, -40, 80);
    scene.add(dirLight);

    let cx = 0, cy = 0, cz = 0;
    voxels.forEach((v) => { cx += v.x; cy += v.y; cz += v.z; });
    cx /= voxels.length; cy /= voxels.length; cz /= voxels.length;

    const boxSize = Math.max(1.6, maxDim / 13.0);
    const geo = new THREE.BoxGeometry(boxSize, boxSize, boxSize);
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const inst = new THREE.InstancedMesh(geo, mat, voxels.length);

    const dummy = new THREE.Object3D();
    voxels.forEach((v, idx) => {
      dummy.position.set(v.x - cx, v.y - cy, v.z - cz);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);
      const tVal = solverField === 'Direct' ? v.T_direct : solverField === 'GMRES(30)' ? v.T_gmres : v.T_cg;
      inst.setColorAt(idx, tempToColor(tVal, tMin, tMax));
    });
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    scene.add(inst);

    let animId;
    const animate = () => {
      animId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(animId);
      controls.dispose();
      geo.dispose();
      mat.dispose();
      renderer.dispose();
    };
  }, [voxels, solverField, tMin, tMax, sizeMm]);

  return (
    <div className="flex rounded-[4px] overflow-hidden border bg-[#0b1320]" style={{ borderColor: 'var(--border)', height: 280 }}>
      <div ref={mountRef} className="flex-1 h-full" />
      <ColorBar tMin={tMin} tMax={tMax} />
    </div>
  );
}

export default function Thermal3DWorkspace({ initialStep = 'preview' }) {
  const [step, setStep] = useState(initialStep); // 'configure' | 'preview' | 'results' | 'comparison' | 'history'
  useEffect(() => {
    setStep(initialStep);
  }, [initialStep]);
  const [geometry, setGeometry] = useState('u_heatsink');
  const [customStlName, setCustomStlName] = useState('');
  const [stlContent, setStlContent] = useState('');
  const [params, setParams] = useState({
    k: 205,
    q_dot: 10000,
    T_hot: 100,
    T_cold: 20,
    resolution: 10,
    tol: 1e-8
  });

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);
  const [displayedSolver, setDisplayedSolver] = useState('Direct');
  const [history, setHistory] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('uew_thermal_3d_history') || '[]');
    } catch {
      return [];
    }
  });

  useEffect(() => {
    runAnalysis('u_heatsink', params);
  }, []);

  const runAnalysis = async (geom = geometry, cfg = params, customStl = stlContent) => {
    setLoading(true);
    setError(null);
    try {
      const payload = {
        geometry: geom,
        stl_content: geom === 'custom' ? customStl : '',
        ...cfg
      };
      const res = await api.compare3DSolvers(payload);
      setResult(res);
      if (res.solvers.find((s) => s.solver_name === 'Direct')?.skipped) {
        setDisplayedSolver('Conjugate Gradient');
      }

      const entry = {
        id: Date.now(),
        timestamp: new Date().toLocaleString(),
        model: geom === 'custom' ? (customStlName || 'custom.stl') : res.geometry_label,
        grid: `${res.grid_dims.join('×')} / ${res.occupied_voxels} vox`,
        unknowns: res.unknowns,
        linDep: res.max_linearity_departure_C?.toFixed(3),
        cgMs: res.solvers.find((s) => s.solver_name === 'Conjugate Gradient')?.time_ms?.toFixed(4),
        gmresMs: res.solvers.find((s) => s.solver_name === 'GMRES(30)')?.time_ms?.toFixed(4),
        directMs: res.solvers.find((s) => s.solver_name === 'Direct')?.skipped
          ? 'Skipped'
          : res.solvers.find((s) => s.solver_name === 'Direct')?.time_ms?.toFixed(4)
      };
      const updated = [entry, ...history].slice(0, 15);
      setHistory(updated);
      try {
        localStorage.setItem('uew_thermal_3d_history', JSON.stringify(updated));
      } catch (_) {}
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      try {
        const buf = ev.target.result;
        const text = typeof buf === 'string' ? buf : normalizeStlBufferToAscii(buf, file.name);
        setCustomStlName(file.name);
        setStlContent(text);
        setGeometry('custom');
        runAnalysis('custom', params, text);
      } catch (err) {
        setError(err.message || 'Failed to parse STL file.');
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const handleDownloadJson = () => {
    if (!result) return;
    const blob = new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `thermal_3d_${result.geometry_type || 'result'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadCsv = async () => {
    try {
      const payload = {
        geometry,
        stl_content: geometry === 'custom' ? stlContent : '',
        ...params
      };
      const blob = await api.export3DCsv(payload);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `thermal_3d_${geometry || 'result'}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.message);
    }
  };

  const steps = [
    { id: 'configure', label: '01 Upload & Simulation Setup', icon: Box },
    { id: 'preview', label: '02 Interactive Mesh Preview', icon: Eye },
    { id: 'results', label: '03 3D Temperature & Flux', icon: Flame },
    { id: 'comparison', label: '04 Solver Comparison Matrix', icon: BarChart3 },
    { id: 'history', label: '05 Simulation History', icon: History }
  ];

  const activeSolverObj = result?.solvers?.find((s) => s.solver_name === displayedSolver) || result?.solvers?.[1];
  const cgSolver = result?.solvers?.find((s) => s.solver_name === 'Conjugate Gradient');
  const gmresSolver = result?.solvers?.find((s) => s.solver_name === 'GMRES(30)');
  const directSolver = result?.solvers?.find((s) => s.solver_name === 'Direct');
  const peakFlux = result?.x_slices?.reduce((m, s) => Math.max(m, Math.abs(s.qx_W_m2)), 0) || 0;

  return (
    <div className="space-y-4">
      {/* Top Step Bar + Quick Geometry Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2" style={{ borderColor: 'var(--border)' }}>
        <div className="flex flex-wrap gap-1.5">
          {steps.map((s) => {
            const Icon = s.icon;
            const active = step === s.id;
            return (
              <button
                key={s.id}
                onClick={() => setStep(s.id)}
                className="px-3 py-1.5 rounded-[4px] text-xs font-mono font-semibold flex items-center border"
                style={{
                  backgroundColor: active ? 'var(--accent)' : 'var(--card)',
                  borderColor: active ? 'var(--accent)' : 'var(--border)',
                  color: active ? '#FFFFFF' : 'var(--text)'
                }}
              >
                <Icon className="w-3.5 h-3.5 mr-1.5" />
                {s.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <select
            value={geometry}
            onChange={(e) => { setGeometry(e.target.value); runAnalysis(e.target.value, params, ''); }}
            className="border rounded-[4px] px-2.5 py-1.5 text-xs font-mono"
            style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)', color: 'var(--text)' }}
          >
            <option value="u_heatsink">U-Shaped Heat Sink (Multi-Fin)</option>
            <option value="complex_l">Complex L-Shaped Component</option>
            <option value="cube">Cube (baseline)</option>
            <option value="sphere">Sphere</option>
            <option value="lblock">Simple L-shaped block</option>
            <option value="heatsink">3-fin heat sink</option>
            {customStlName && <option value="custom">{customStlName}</option>}
          </select>
          <button
            onClick={() => runAnalysis(geometry, params, stlContent)}
            disabled={loading}
            className="px-3.5 py-1.5 rounded-[4px] text-xs font-semibold text-white flex items-center disabled:opacity-50"
            style={{ backgroundColor: '#0284c7' }}
          >
            <Play className="w-3.5 h-3.5 mr-1.5 fill-current" />
            {loading ? 'Solving...' : 'Run 3 Solvers'}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-[4px] border text-xs font-mono" style={{ borderColor: 'var(--err)', color: 'var(--err)', backgroundColor: 'var(--card)' }}>
          Error: {error}
        </div>
      )}

      {/* STEP 01: MODEL UPLOAD + MATERIAL & SOLVER EXECUTION PLAN */}
      {step === 'configure' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="border rounded-[4px] p-4 space-y-3" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
            <h3 className="text-xs font-bold uppercase font-mono pb-2 border-b" style={{ borderColor: 'var(--border)' }}>
              3D Model Upload &amp; Assignment Presets
            </h3>
            <div className="grid grid-cols-1 gap-2">
              {[
                { id: 'u_heatsink', title: 'U-Shaped Heat Sink (Multi-Fin)', desc: '40×40×36 mm • 84 triangles • U-channel + 4 internal fins' },
                { id: 'complex_l', title: 'Complex L-Shaped Component', desc: '40×40×34 mm • 72 triangles • Stepped elbow + 3 cooling ribs' },
                { id: 'cube', title: 'Cube (Baseline)', desc: '40×40×40 mm • 12 triangles • Linear check' },
                { id: 'heatsink', title: '3-Fin Heat Sink', desc: '40×40×28 mm • 48 triangles • Flat base + 3 fins' },
                { id: 'lblock', title: 'L-Shaped Block', desc: '40×40×20 mm • 24 triangles • 90° bend' },
                { id: 'sphere', title: 'Sphere', desc: '40×40×40 mm • 352 triangles • Curved surface' }
              ].map((g) => (
                <button
                  key={g.id}
                  onClick={() => { setGeometry(g.id); runAnalysis(g.id, params, ''); }}
                  className="p-2.5 rounded-[4px] border text-left"
                  style={{
                    backgroundColor: geometry === g.id ? 'rgba(232, 89, 12, 0.08)' : 'var(--bg)',
                    borderColor: geometry === g.id ? 'var(--accent)' : 'var(--border)'
                  }}
                >
                  <div className="text-xs font-bold" style={{ color: geometry === g.id ? 'var(--accent)' : 'var(--text)' }}>{g.title}</div>
                  <div className="text-[11px]" style={{ color: 'var(--muted)' }}>{g.desc}</div>
                </button>
              ))}
            </div>
            <label className="block border-2 border-dashed rounded-[4px] p-3 text-center cursor-pointer" style={{ borderColor: 'var(--border)' }}>
              <Upload className="w-4 h-4 mx-auto mb-1" style={{ color: 'var(--muted)' }} />
              <div className="text-xs font-semibold">{customStlName ? `Loaded: ${customStlName}` : 'Upload Custom ASCII / Binary STL'}</div>
              <div className="text-[10px]" style={{ color: 'var(--muted)' }}>X-axis ray-cast occupancy voxelization</div>
              <input type="file" accept=".stl" className="hidden" onChange={handleFileUpload} />
            </label>
          </div>

          <div className="border rounded-[4px] p-4 space-y-3" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
            <h3 className="text-xs font-bold uppercase font-mono pb-2 border-b" style={{ borderColor: 'var(--border)' }}>
              Material &amp; Thermal Properties
            </h3>
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div>
                <label className="text-[11px]" style={{ color: 'var(--muted)' }}>Material</label>
                <input type="text" readOnly value="Aluminium 6061" className="w-full mt-1 border rounded-[4px] px-2 py-1 font-mono" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }} />
              </div>
              <div>
                <label className="text-[11px]" style={{ color: 'var(--muted)' }}>Conductivity k (W/m·K)</label>
                <input type="number" value={params.k} onChange={(e) => setParams({ ...params, k: parseFloat(e.target.value) || 205 })} className="w-full mt-1 border rounded-[4px] px-2 py-1 font-mono" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }} />
              </div>
              <div>
                <label className="text-[11px]" style={{ color: 'var(--muted)' }}>Hot boundary min-X (°C)</label>
                <input type="number" value={params.T_hot} onChange={(e) => setParams({ ...params, T_hot: parseFloat(e.target.value) || 100 })} className="w-full mt-1 border rounded-[4px] px-2 py-1 font-mono" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }} />
              </div>
              <div>
                <label className="text-[11px]" style={{ color: 'var(--muted)' }}>Cold boundary max-X (°C)</label>
                <input type="number" value={params.T_cold} onChange={(e) => setParams({ ...params, T_cold: parseFloat(e.target.value) || 20 })} className="w-full mt-1 border rounded-[4px] px-2 py-1 font-mono" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }} />
              </div>
              <div>
                <label className="text-[11px]" style={{ color: 'var(--muted)' }}>Heat Generation q̇ (W/m³)</label>
                <input type="number" value={params.q_dot} onChange={(e) => setParams({ ...params, q_dot: parseFloat(e.target.value) || 10000 })} className="w-full mt-1 border rounded-[4px] px-2 py-1 font-mono" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }} />
              </div>
              <div>
                <label className="text-[11px]" style={{ color: 'var(--muted)' }}>Voxel Resolution</label>
                <select value={params.resolution} onChange={(e) => { const next = { ...params, resolution: parseInt(e.target.value, 10) }; setParams(next); runAnalysis(geometry, next, stlContent); }} className="w-full mt-1 border rounded-[4px] px-2 py-1 font-mono" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
                  {[4, 6, 8, 10, 12].map((r) => <option key={r} value={r}>{r} cells</option>)}
                </select>
              </div>
            </div>
          </div>

          <div className="border rounded-[4px] p-4 space-y-2.5" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
            <h3 className="text-xs font-bold uppercase font-mono pb-2 border-b" style={{ borderColor: 'var(--border)' }}>
              Solver Execution Plan
            </h3>
            {[
              { id: '01', name: 'Direct Solver', desc: 'Dense Gaussian elimination — O(N³) memory/time — reference solution' },
              { id: '02', name: 'Conjugate Gradient (CG)', desc: 'Iterative SPD Krylov method — O(N) memory — optimal conduction solver' },
              { id: '03', name: 'GMRES(30) Solver', desc: 'Iterative restarted Arnoldi Krylov — general nonsymmetric systems' }
            ].map((s) => (
              <div key={s.id} className="p-2.5 rounded-[4px] border text-xs" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
                <div className="flex items-center justify-between font-bold">
                  <span>{s.id} • {s.name}</span>
                  <CheckCircle2 className="w-3.5 h-3.5" style={{ color: 'var(--ok)' }} />
                </div>
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--muted)' }}>{s.desc}</div>
              </div>
            ))}
            <button onClick={() => setStep('preview')} className="w-full py-2 rounded-[4px] text-xs font-bold text-white" style={{ backgroundColor: 'var(--accent)' }}>
              Inspect 3D Mesh Preview →
            </button>
          </div>
        </div>
      )}

      {/* STEP 02: INTERACTIVE MESH PREVIEW (Matches Page 8 Screenshot!) */}
      {step === 'preview' && (
        loading ? <LoadingSpinner text="Loading 3D STL Mesh & Thermal Field..." /> :
        result && (
          <div className="space-y-4">
            <div className="border rounded-[4px] p-4 space-y-3" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-xs font-bold uppercase font-mono">Interactive Mesh Preview</h3>
                  <p className="text-[11px] font-mono" style={{ color: 'var(--muted)' }}>{result.geometry_label} • Blue = colder, Red = hotter ({displayedSolver})</p>
                </div>
                <select
                  value={displayedSolver}
                  onChange={(e) => setDisplayedSolver(e.target.value)}
                  className="border rounded px-2.5 py-1 text-xs font-mono"
                  style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
                >
                  {!directSolver?.skipped && <option value="Direct">Direct (Gaussian LU)</option>}
                  <option value="Conjugate Gradient">Conjugate Gradient (CG)</option>
                  <option value="GMRES(30)">GMRES(30)</option>
                </select>
              </div>

              <STLMesh3DViewer
                stlText={result.generated_stl}
                voxels={result.voxels}
                solverField={displayedSolver}
                mode="thermal"
                tMin={result.min_T}
                tMax={result.max_T}
                sizeMm={result.size_mm}
                height={340}
                showControlsBar={true}
              />

              <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 text-xs font-mono pt-1">
                <div className="p-2.5 rounded-[4px] border" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
                  <div className="text-[10px]" style={{ color: 'var(--muted)' }}>Model</div>
                  <div className="font-bold">{result.geometry_label}</div>
                </div>
                <div className="p-2.5 rounded-[4px] border" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
                  <div className="text-[10px]" style={{ color: 'var(--muted)' }}>Dimensions (mm)</div>
                  <div className="font-bold">{result.size_mm.map((v) => v.toFixed(1)).join(' × ')}</div>
                </div>
                <div className="p-2.5 rounded-[4px] border" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
                  <div className="text-[10px]" style={{ color: 'var(--muted)' }}>Triangles</div>
                  <div className="font-bold">{result.triangle_count}</div>
                </div>
                <div className="p-2.5 rounded-[4px] border" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
                  <div className="text-[10px]" style={{ color: 'var(--muted)' }}>Voxels / Unknowns</div>
                  <div className="font-bold">{result.occupied_voxels} / {result.unknowns}</div>
                </div>
              </div>
            </div>

            <div className="border rounded-[4px] p-4 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs font-mono" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              <div className="p-2.5 rounded-[4px] border" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
                <div className="text-[10px]" style={{ color: 'var(--muted)' }}>Thermal Conductivity</div>
                <div className="font-bold text-sm">{params.k} W/(m·K)</div>
              </div>
              <div className="p-2.5 rounded-[4px] border" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
                <div className="text-[10px]" style={{ color: 'var(--muted)' }}>Hot boundary (minimum X)</div>
                <div className="font-bold text-sm" style={{ color: '#ef4444' }}>{params.T_hot} °C</div>
              </div>
              <div className="p-2.5 rounded-[4px] border" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
                <div className="text-[10px]" style={{ color: 'var(--muted)' }}>Cold boundary (maximum X)</div>
                <div className="font-bold text-sm" style={{ color: '#0284c7' }}>{params.T_cold} °C</div>
              </div>
            </div>
          </div>
        )
      )}

      {/* STEP 03: 3D TEMPERATURE & HEAT DISTRIBUTION (Matches Page 12 Screenshot!) */}
      {step === 'results' && (
        loading ? <LoadingSpinner text="Solving Direct, CG & GMRES(30)..." /> :
        result && (
          <div className="space-y-4">
            {/* 8 KPI Cards */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 text-xs font-mono">
              {[
                { label: 'Convergence', val: activeSolverObj?.converged ? 'Converged' : 'Skipped' },
                { label: 'Execution Time', val: activeSolverObj?.skipped ? 'Skipped' : `${activeSolverObj?.time_ms.toFixed(4)} ms` },
                { label: 'Working Memory', val: `${activeSolverObj?.memory_kb.toFixed(2)} KB` },
                { label: 'Minimum Temperature', val: `${result.min_T.toFixed(2)} °C` },
                { label: 'Average Voxel Temp', val: `${result.mean_T.toFixed(3)} °C` },
                { label: 'Maximum Temperature', val: `${result.max_T.toFixed(2)} °C` },
                { label: 'Heat Generated (Solid)', val: `${result.heat_generated_W.toFixed(4)} W` },
                { label: 'Peak Axial Heat Flux', val: `${peakFlux.toExponential(3)} W/m²` }
              ].map((c) => (
                <div key={c.label} className="p-2.5 rounded-[4px] border" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
                  <div className="text-[10px]" style={{ color: 'var(--muted)' }}>{c.label}</div>
                  <div className="font-bold mt-0.5">{c.val}</div>
                </div>
              ))}
            </div>

            {/* Side-by-side Original 3D Geometry vs Solved Temperature Distribution */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="border rounded-[4px] p-3 space-y-2" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
                <div className="text-xs font-bold font-mono">Original 3D Geometry ({result.geometry_label})</div>
                <STLMesh3DViewer stlText={result.generated_stl} mode="original" sizeMm={result.size_mm} height={260} />
              </div>
              <div className="border rounded-[4px] p-3 space-y-2" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold font-mono">Solved Temperature Distribution</span>
                  <select value={displayedSolver} onChange={(e) => setDisplayedSolver(e.target.value)} className="border rounded px-2 py-0.5 text-[11px] font-mono" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
                    {!directSolver?.skipped && <option value="Direct">Direct</option>}
                    <option value="Conjugate Gradient">CG</option>
                    <option value="GMRES(30)">GMRES(30)</option>
                  </select>
                </div>
                <STLMesh3DViewer stlText={result.generated_stl} voxels={result.voxels} solverField={displayedSolver} mode="thermal" tMin={result.min_T} tMax={result.max_T} sizeMm={result.size_mm} height={260} />
              </div>
            </div>

            {/* 3D Voxel Temperature Field */}
            <div className="border rounded-[4px] p-3 space-y-2" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              <div className="flex justify-between text-xs font-mono">
                <span className="font-bold">3D Voxel Temperature Field ({result.occupied_voxels} occupied voxels)</span>
                <span style={{ color: 'var(--accent)' }}>Linearity Departure: {result.max_linearity_departure_C.toFixed(3)} °C • Balance Error: {result.energy_balance_error.toExponential(2)}</span>
              </div>
              <Voxel3DViewer voxels={result.voxels} solverField={displayedSolver} tMin={result.min_T} tMax={result.max_T} sizeMm={result.size_mm} />
            </div>

            {/* Bottom 2 Charts: X-slice Average Temperature & Axial Heat Flux */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="border rounded-[4px] p-3" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
                <div className="text-xs font-bold font-mono mb-2">Average Temperature Across X Slices (°C)</div>
                <div className="h-52">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={result.x_slices}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#D5D9DE" />
                      <XAxis dataKey="x_m" tickFormatter={(v) => v.toFixed(3)} tick={{ fontSize: 10 }} />
                      <YAxis tick={{ fontSize: 10 }} />
                      <Tooltip />
                      <Line type="monotone" dataKey="avg_T_C" name="Slice Avg Temp (°C)" stroke="#38bdf8" strokeWidth={2} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
              <div className="border rounded-[4px] p-3" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
                <div className="text-xs font-bold font-mono mb-2">Axial Conductive Heat Flux (qx = -k dT/dx)</div>
                <div className="h-52">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={result.x_slices}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#D5D9DE" />
                      <XAxis dataKey="x_m" tickFormatter={(v) => v.toFixed(3)} tick={{ fontSize: 10 }} />
                      <YAxis tick={{ fontSize: 10 }} />
                      <Tooltip />
                      <Line type="monotone" dataKey="qx_W_m2" name="Heat Flux (W/m²)" stroke="#f59e0b" strokeWidth={2} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          </div>
        )
      )}

      {/* STEP 04: SOLVER COMPARISON MATRIX */}
      {step === 'comparison' && result && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-mono" style={{ color: 'var(--muted)' }}>
              Shared 3D FVM System ({result.unknowns} unknowns, {result.geometry_label}, tol {params.tol})
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={handleDownloadCsv}
                className="px-3 py-1.5 rounded-[4px] border text-xs font-mono font-semibold flex items-center gap-1.5"
                style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)', color: 'var(--text)' }}
              >
                <Download className="w-3.5 h-3.5" /> Export CSV
              </button>
              <button
                onClick={handleDownloadJson}
                className="px-3 py-1.5 rounded-[4px] border text-xs font-mono font-semibold flex items-center gap-1.5"
                style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)', color: 'var(--text)' }}
              >
                <Download className="w-3.5 h-3.5" /> Export JSON
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {result.solvers.map((s) => (
              <div key={s.solver_name} className="p-3 rounded-[4px] border font-mono text-xs space-y-1" style={{ backgroundColor: 'var(--card)', borderColor: s.solver_name === 'Conjugate Gradient' ? 'var(--ok)' : 'var(--border)' }}>
                <div className="font-bold text-sm" style={{ color: s.solver_name === 'Conjugate Gradient' ? 'var(--ok)' : 'var(--text)' }}>{s.solver_name}</div>
                <div className="text-[11px]" style={{ color: 'var(--muted)' }}>{s.method}</div>
                <div className="text-base font-bold pt-1">{s.skipped ? 'SKIPPED (>1200 unknowns)' : `${s.time_ms.toFixed(4)} ms`}</div>
                <div>Memory: <strong>{s.memory_kb.toFixed(2)} KB</strong> • Iters: <strong>{s.solver_name === 'Direct' ? '—' : s.iterations}</strong></div>
                <div>Residual: {s.final_residual.toExponential(2)} • ΔT vs Direct: {s.max_delta_T_vs_direct.toExponential(2)} °C</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="border rounded-[4px] p-3" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              <div className="text-xs font-bold font-mono mb-2">Execution Time (ms)</div>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={result.solvers.filter((s) => !s.skipped).map((s) => ({
                    name: s.solver_name === 'Conjugate Gradient' ? 'CG' : s.solver_name,
                    Time_ms: Number(s.time_ms.toFixed(4))
                  }))}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#D5D9DE" />
                    <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip />
                    <Bar dataKey="Time_ms" name="Time (ms)" fill="#0284c7" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="border rounded-[4px] p-3" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              <div className="text-xs font-bold font-mono mb-2">Working Memory (KB)</div>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={result.solvers.map((s) => ({
                    name: s.solver_name === 'Conjugate Gradient' ? 'CG' : s.solver_name,
                    Memory_KB: Number(s.memory_kb.toFixed(2))
                  }))}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#D5D9DE" />
                    <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip />
                    <Bar dataKey="Memory_KB" name="Memory (KB)" fill="#10b981" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="border rounded-[4px] p-3" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              <div className="text-xs font-bold font-mono mb-2">Convergence History (log10 Residual)</div>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={(() => {
                    const cgHist = cgSolver?.residual_history || [];
                    const gmHist = gmresSolver?.residual_history || [];
                    const len = Math.max(cgHist.length, gmHist.length);
                    const rows = [];
                    for (let i = 0; i < len; i++) {
                      rows.push({
                        iter: i,
                        CG: cgHist[i] ? Number(Math.log10(Math.max(1e-16, cgHist[i])).toFixed(2)) : null,
                        GMRES: gmHist[i] ? Number(Math.log10(Math.max(1e-16, gmHist[i])).toFixed(2)) : null
                      });
                    }
                    return rows;
                  })()}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#D5D9DE" />
                    <XAxis dataKey="iter" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: '10px' }} />
                    <Line type="monotone" dataKey="CG" name="Conjugate Gradient" stroke="#E8590C" strokeWidth={2} dot={false} />
                    <Line type="monotone" dataKey="GMRES" name="GMRES(30)" stroke="#7c3aed" strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          <div className="border rounded-[4px] overflow-x-auto" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
            <table className="w-full text-left text-xs font-mono">
              <thead style={{ backgroundColor: 'var(--bg)', color: 'var(--muted)' }}>
                <tr>
                  <th className="p-2">Solver</th><th className="p-2">Method</th><th className="p-2">Time (ms)</th>
                  <th className="p-2">Memory (KB)</th><th className="p-2">Iterations</th><th className="p-2">Max ΔT vs Direct</th><th className="p-2">Efficiency</th>
                </tr>
              </thead>
              <tbody>
                {result.solvers.map((s) => (
                  <tr key={s.solver_name} className="border-t" style={{ borderColor: 'var(--border)' }}>
                    <td className="p-2 font-bold">{s.solver_name}</td>
                    <td className="p-2">{s.method}</td>
                    <td className="p-2">{s.skipped ? 'Skipped' : s.time_ms.toFixed(4)}</td>
                    <td className="p-2">{s.memory_kb.toFixed(2)}</td>
                    <td className="p-2">{s.solver_name === 'Direct' ? '—' : s.iterations}</td>
                    <td className="p-2">{s.solver_name === 'Direct' ? 'reference' : `${s.max_delta_T_vs_direct.toExponential(2)} °C`}</td>
                    <td className="p-2">{s.efficiency_note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* STEP 05: SIMULATION HISTORY */}
      {step === 'history' && (
        <div className="border rounded-[4px] p-4 space-y-2" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
          <div className="text-xs font-bold uppercase font-mono">Saved 3D Solver Simulation Runs</div>
          {history.length === 0 ? (
            <div className="text-xs py-6 text-center" style={{ color: 'var(--muted)' }}>No simulation runs recorded yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono">
                <thead style={{ backgroundColor: 'var(--bg)', color: 'var(--muted)' }}>
                  <tr>
                    <th className="p-2">Completed</th><th className="p-2">Model</th><th className="p-2">Grid / Voxels</th>
                    <th className="p-2">Linearity Dep.</th><th className="p-2">Direct (ms)</th><th className="p-2">CG (ms)</th><th className="p-2">GMRES(30) (ms)</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((h) => (
                    <tr key={h.id} className="border-t" style={{ borderColor: 'var(--border)' }}>
                      <td className="p-2">{h.timestamp}</td>
                      <td className="p-2 font-bold">{h.model}</td>
                      <td className="p-2">{h.grid}</td>
                      <td className="p-2">{h.linDep} °C</td>
                      <td className="p-2">{h.directMs}</td>
                      <td className="p-2" style={{ color: 'var(--ok)' }}>{h.cgMs}</td>
                      <td className="p-2">{h.gmresMs}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
