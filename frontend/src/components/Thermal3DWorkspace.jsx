import React, { useState, useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  Box, Upload, Play, CheckCircle2, Flame, Activity, History, Layers, BarChart3
} from 'lucide-react';
import {
  ResponsiveContainer, LineChart, Line, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend
} from 'recharts';
import { api } from '../api/client';
import LoadingSpinner from './LoadingSpinner';

function tempToColor(t, tMin = 20, tMax = 100) {
  const u = Math.max(0, Math.min(1, (t - tMin) / Math.max(1e-6, tMax - tMin)));
  const c = new THREE.Color();
  // Blue (0.66) -> Cyan -> Green -> Yellow -> Red (0.0)
  c.setHSL((1 - u) * 0.66, 0.92, 0.50);
  return c;
}

function Voxel3DViewer({ voxels, solverField, tMin, tMax, sizeMm }) {
  const mountRef = useRef(null);

  useEffect(() => {
    const container = mountRef.current;
    if (!container || !voxels || voxels.length === 0) return;

    const width = container.clientWidth || 520;
    const height = 320;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0f172a);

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

    const grid = new THREE.GridHelper(maxDim * 2, 12, 0x334155, 0x1e293b);
    grid.rotation.x = Math.PI / 2;
    scene.add(grid);

    scene.add(new THREE.AmbientLight(0xffffff, 0.75));
    const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
    dirLight.position.set(60, -40, 80);
    scene.add(dirLight);

    // Center voxels around origin
    let cx = 0, cy = 0, cz = 0;
    voxels.forEach((v) => { cx += v.x; cy += v.y; cz += v.z; });
    cx /= voxels.length; cy /= voxels.length; cz /= voxels.length;

    const boxSize = Math.max(1.8, (maxDim / 11.5));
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

    controls.target.set(0, 0, 0);
    controls.update();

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
    <div className="relative rounded-[4px] overflow-hidden border" style={{ borderColor: 'var(--border)' }}>
      <div ref={mountRef} className="w-full h-[320px]" />
      <div className="absolute bottom-2 left-2 bg-slate-900/80 text-slate-200 text-[10px] font-mono px-2 py-1 rounded">
        3D Voxel Field ({solverField}) • Drag to orbit, scroll to zoom • Blue = {tMin}°C → Red = {tMax}°C
      </div>
    </div>
  );
}

export default function Thermal3DWorkspace() {
  const [step, setStep] = useState('configure'); // 'configure' | 'results' | 'comparison' | 'history'
  const [geometry, setGeometry] = useState('lblock');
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
  const [displayedSolver, setDisplayedSolver] = useState('Conjugate Gradient');
  const [history, setHistory] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('uew_thermal_3d_history') || '[]');
    } catch {
      return [];
    }
  });

  useEffect(() => {
    runAnalysis('lblock', params);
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

      // Save compact summary to localStorage history
      const entry = {
        id: Date.now(),
        timestamp: new Date().toLocaleString(),
        model: geom === 'custom' ? (customStlName || 'custom.stl') : res.geometry_label,
        grid: `${res.grid_dims.join('x')} / ${res.occupied_voxels} vox`,
        unknowns: res.unknowns,
        linDep: res.max_linearity_departure_C?.toFixed(3),
        cgMs: res.solvers.find((s) => s.solver_name === 'Conjugate Gradient')?.time_ms?.toFixed(3),
        gmresMs: res.solvers.find((s) => s.solver_name === 'GMRES(30)')?.time_ms?.toFixed(3),
        directMs: res.solvers.find((s) => s.solver_name === 'Direct')?.skipped
          ? 'Skipped'
          : res.solvers.find((s) => s.solver_name === 'Direct')?.time_ms?.toFixed(3),
        snapshot: res
      };
      const updated = [entry, ...history].slice(0, 15);
      setHistory(updated);
      try {
        localStorage.setItem('uew_thermal_3d_history', JSON.stringify(updated.map((h) => ({ ...h, snapshot: undefined }))));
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
      const text = typeof ev.target.result === 'string' ? ev.target.result : '';
      setCustomStlName(file.name);
      setStlContent(text);
      setGeometry('custom');
      runAnalysis('custom', params, text);
    };
    reader.readAsText(file);
  };

  const steps = [
    { id: 'configure', label: '01 Model & Solvers', icon: Box },
    { id: 'results', label: '02 3D Temperature & Flux', icon: Flame },
    { id: 'comparison', label: '03 Solver Matrix & Scaling', icon: BarChart3 },
    { id: 'history', label: '04 Simulation History', icon: History }
  ];

  const cgSolver = result?.solvers?.find((s) => s.solver_name === 'Conjugate Gradient');
  const gmresSolver = result?.solvers?.find((s) => s.solver_name === 'GMRES(30)');
  const directSolver = result?.solvers?.find((s) => s.solver_name === 'Direct');

  return (
    <div className="space-y-4">
      {/* Sub-navigation Steps */}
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

        <button
          onClick={() => runAnalysis(geometry, params, stlContent)}
          disabled={loading}
          className="px-3.5 py-1.5 rounded-[4px] text-xs font-semibold text-white flex items-center disabled:opacity-50"
          style={{ backgroundColor: '#0284c7' }}
        >
          <Play className="w-3.5 h-3.5 mr-1.5 fill-current" />
          {loading ? 'Solving 3 Solvers...' : 'Run All 3 C++ Solvers'}
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-[4px] border text-xs font-mono" style={{ borderColor: 'var(--err)', color: 'var(--err)', backgroundColor: 'var(--card)' }}>
          Error: {error}
        </div>
      )}

      {/* STEP 01: MODEL UPLOAD / SELECTION + CONFIGURE */}
      {step === 'configure' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Left: Built-in Geometries & STL Upload */}
          <div className="border rounded-[4px] p-4 space-y-3" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
            <h3 className="text-xs font-bold uppercase font-mono pb-2 border-b" style={{ borderColor: 'var(--border)' }}>
              3D Geometry Selection (STL Voxelizer)
            </h3>
            <div className="grid grid-cols-1 gap-2">
              {[
                { id: 'cube', title: 'Cube (Baseline)', desc: '40×40×40 mm • Linear field (~0.008°C departure)' },
                { id: 'lblock', title: 'L-Shaped Block', desc: '40×40×20 mm • 16mm arm, strong 2D/3D corner turn' },
                { id: 'heatsink', title: '3-Fin Heat Sink', desc: '40×40×28 mm • Base plate + 3 longitudinal fins' },
                { id: 'sphere', title: 'Sphere', desc: '40×40×40 mm • Curved cross-section voxelized mesh' }
              ].map((g) => (
                <button
                  key={g.id}
                  onClick={() => { setGeometry(g.id); runAnalysis(g.id, params, ''); }}
                  className="p-2.5 rounded-[4px] border text-left transition-none"
                  style={{
                    backgroundColor: geometry === g.id ? 'rgba(232, 89, 12, 0.08)' : 'var(--bg)',
                    borderColor: geometry === g.id ? 'var(--accent)' : 'var(--border)'
                  }}
                >
                  <div className="text-xs font-bold" style={{ color: geometry === g.id ? 'var(--accent)' : 'var(--text)' }}>
                    {g.title}
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--muted)' }}>{g.desc}</div>
                </button>
              ))}
            </div>

            <label className="block border-2 border-dashed rounded-[4px] p-3 text-center cursor-pointer" style={{ borderColor: 'var(--border)' }}>
              <Upload className="w-4 h-4 mx-auto mb-1" style={{ color: 'var(--muted)' }} />
              <div className="text-xs font-semibold">
                {customStlName ? `Loaded: ${customStlName}` : 'Upload Custom ASCII STL Model'}
              </div>
              <div className="text-[10px]" style={{ color: 'var(--muted)' }}>X-axis ray-cast occupancy voxelization</div>
              <input type="file" accept=".stl" className="hidden" onChange={handleFileUpload} />
            </label>
          </div>

          {/* Middle: Material & Thermal Conditions */}
          <div className="border rounded-[4px] p-4 space-y-3" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
            <h3 className="text-xs font-bold uppercase font-mono pb-2 border-b" style={{ borderColor: 'var(--border)' }}>
              Material &amp; Boundary Conditions
            </h3>
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div>
                <label className="text-[11px]" style={{ color: 'var(--muted)' }}>Conductivity k (W/m·K)</label>
                <input
                  type="number"
                  value={params.k}
                  onChange={(e) => setParams({ ...params, k: parseFloat(e.target.value) || 205 })}
                  className="w-full mt-1 border rounded-[4px] px-2 py-1 font-mono"
                  style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
                />
              </div>
              <div>
                <label className="text-[11px]" style={{ color: 'var(--muted)' }}>Heat Gen q̇ (W/m³)</label>
                <input
                  type="number"
                  value={params.q_dot}
                  onChange={(e) => setParams({ ...params, q_dot: parseFloat(e.target.value) || 10000 })}
                  className="w-full mt-1 border rounded-[4px] px-2 py-1 font-mono"
                  style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
                />
              </div>
              <div>
                <label className="text-[11px]" style={{ color: 'var(--muted)' }}>Hot min-X (°C)</label>
                <input
                  type="number"
                  value={params.T_hot}
                  onChange={(e) => setParams({ ...params, T_hot: parseFloat(e.target.value) || 100 })}
                  className="w-full mt-1 border rounded-[4px] px-2 py-1 font-mono"
                  style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
                />
              </div>
              <div>
                <label className="text-[11px]" style={{ color: 'var(--muted)' }}>Cold max-X (°C)</label>
                <input
                  type="number"
                  value={params.T_cold}
                  onChange={(e) => setParams({ ...params, T_cold: parseFloat(e.target.value) || 20 })}
                  className="w-full mt-1 border rounded-[4px] px-2 py-1 font-mono"
                  style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
                />
              </div>
            </div>

            <div>
              <label className="text-[11px] block mb-1" style={{ color: 'var(--muted)' }}>
                Voxel Resolution (cells along longest axis): <strong className="font-mono">{params.resolution}</strong>
              </label>
              <div className="grid grid-cols-5 gap-1">
                {[4, 6, 8, 10, 12].map((r) => (
                  <button
                    key={r}
                    onClick={() => {
                      const next = { ...params, resolution: r };
                      setParams(next);
                      runAnalysis(geometry, next, stlContent);
                    }}
                    className="py-1 text-xs font-mono rounded-[4px] border"
                    style={{
                      backgroundColor: params.resolution === r ? 'var(--accent)' : 'var(--bg)',
                      borderColor: params.resolution === r ? 'var(--accent)' : 'var(--border)',
                      color: params.resolution === r ? '#FFFFFF' : 'var(--text)'
                    }}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>

            {result && (
              <div className="p-2.5 rounded-[4px] border text-[11px] font-mono space-y-1" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
                <div><strong>Grid:</strong> {result.grid_dims.join(' × ')} ({result.occupied_voxels} voxels, {result.unknowns} unknowns)</div>
                <div><strong>Linearity Departure:</strong> {result.max_linearity_departure_C.toFixed(3)} °C</div>
                <div><strong>Energy Balance Err:</strong> {result.energy_balance_error.toExponential(2)}</div>
              </div>
            )}
          </div>

          {/* Right: Solver Execution Plan */}
          <div className="border rounded-[4px] p-4 space-y-2.5" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
            <h3 className="text-xs font-bold uppercase font-mono pb-2 border-b" style={{ borderColor: 'var(--border)' }}>
              C++17 Solver Execution Plan
            </h3>
            {[
              { id: '01', name: 'Direct Solver (Gaussian LU)', desc: 'Dense partial pivoting • O(N³) time, O(N²) mem • Reference' },
              { id: '02', name: 'Conjugate Gradient (CG)', desc: 'Matrix-free SPD Krylov • 4 work vectors O(N) • Optimal' },
              { id: '03', name: 'Restarted GMRES(30)', desc: 'Arnoldi + Givens rotations • O(N·m) • Nonsymmetric-ready' }
            ].map((item) => (
              <div key={item.id} className="p-2.5 rounded-[4px] border text-xs" style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}>
                <div className="flex items-center justify-between font-bold">
                  <span>{item.id} • {item.name}</span>
                  <CheckCircle2 className="w-3.5 h-3.5" style={{ color: 'var(--ok)' }} />
                </div>
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--muted)' }}>{item.desc}</div>
              </div>
            ))}
            <button
              onClick={() => setStep('results')}
              className="w-full py-2 rounded-[4px] text-xs font-bold text-white mt-2"
              style={{ backgroundColor: 'var(--accent)' }}
            >
              Inspect 3D Results &amp; Comparison →
            </button>
          </div>
        </div>
      )}

      {/* STEP 02: 3D TEMPERATURE & HEAT DISTRIBUTION */}
      {step === 'results' && (
        loading ? <LoadingSpinner text="Voxelizing STL & running Direct, CG, GMRES(30) in C++..." /> :
        result && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-2.5 text-xs font-mono">
              {[
                { label: 'Geometry', val: result.geometry_label },
                { label: 'Occupied / Unknowns', val: `${result.occupied_voxels} / ${result.unknowns}` },
                { label: 'Mean Temp', val: `${result.mean_T.toFixed(2)} °C` },
                { label: 'Linearity Departure', val: `${result.max_linearity_departure_C.toFixed(3)} °C`, highlight: result.max_linearity_departure_C > 1.0 },
                { label: 'Heat In / Out', val: `${result.heat_in_W.toFixed(1)} / ${result.heat_out_W.toFixed(1)} W` },
                { label: 'Balance Error', val: result.energy_balance_error.toExponential(2) }
              ].map((c) => (
                <div key={c.label} className="p-2.5 rounded-[4px] border" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
                  <div className="text-[10px]" style={{ color: 'var(--muted)' }}>{c.label}</div>
                  <div className="font-bold mt-0.5" style={{ color: c.highlight ? 'var(--accent)' : 'var(--text)' }}>{c.val}</div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="border rounded-[4px] p-3 space-y-2" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold font-mono">3D Voxel Temperature Field</span>
                  <select
                    value={displayedSolver}
                    onChange={(e) => setDisplayedSolver(e.target.value)}
                    className="border rounded px-2 py-0.5 text-xs font-mono"
                    style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
                  >
                    <option value="Conjugate Gradient">Conjugate Gradient (CG)</option>
                    <option value="GMRES(30)">GMRES(30)</option>
                    {!directSolver?.skipped && <option value="Direct">Direct (Gaussian LU)</option>}
                  </select>
                </div>
                <Voxel3DViewer
                  voxels={result.voxels}
                  solverField={displayedSolver}
                  tMin={result.min_T}
                  tMax={result.max_T}
                  sizeMm={result.size_mm}
                />
              </div>

              <div className="border rounded-[4px] p-3 space-y-3" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
                <div className="text-xs font-bold font-mono">X-Slice Temperature &amp; Axial Heat Flux (qx = -k dT/dx)</div>
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={result.x_slices} margin={{ top: 5, right: 15, left: 0, bottom: 10 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#D5D9DE" />
                      <XAxis dataKey="x_m" tickFormatter={(v) => v.toFixed(3)} tick={{ fontSize: 10 }} />
                      <YAxis yAxisId="left" tick={{ fontSize: 10 }} />
                      <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 10 }} />
                      <Tooltip />
                      <Legend wrapperStyle={{ fontSize: '10px' }} />
                      <Line yAxisId="left" type="monotone" dataKey="avg_T_C" name="Avg Temp (°C)" stroke="#0284c7" strokeWidth={2} />
                      <Line yAxisId="right" type="monotone" dataKey="qx_W_m2" name="Heat Flux qx (W/m²)" stroke="#E8590C" strokeWidth={2} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
            </div>
          </div>
        )
      )}

      {/* STEP 03: SOLVER COMPARISON MATRIX */}
      {step === 'comparison' && result && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {result.solvers.map((s) => (
              <div key={s.solver_name} className="p-3 rounded-[4px] border font-mono text-xs space-y-1" style={{ backgroundColor: 'var(--card)', borderColor: s.solver_name === 'Conjugate Gradient' ? 'var(--ok)' : 'var(--border)' }}>
                <div className="font-bold text-sm" style={{ color: s.solver_name === 'Conjugate Gradient' ? 'var(--ok)' : 'var(--text)' }}>
                  {s.solver_name}
                </div>
                <div className="text-[11px]" style={{ color: 'var(--muted)' }}>{s.method}</div>
                <div className="text-base font-bold pt-1">
                  {s.skipped ? 'SKIPPED (>1200 unknowns)' : `${s.time_ms.toFixed(4)} ms`}
                </div>
                <div>Memory: <strong>{s.memory_kb.toFixed(2)} KB</strong> • Iters: <strong>{s.solver_name === 'Direct' ? '—' : s.iterations}</strong></div>
                <div>Residual: {s.final_residual.toExponential(2)} • ΔT vs Direct: {s.max_delta_T_vs_direct.toExponential(2)} °C</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="border rounded-[4px] p-3" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              <div className="text-xs font-bold font-mono mb-2">Execution Time (ms) &amp; Working Memory (KB)</div>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={result.solvers.filter((s) => !s.skipped).map((s) => ({
                    name: s.solver_name,
                    Time_ms: Number(s.time_ms.toFixed(4)),
                    Memory_KB: Number(s.memory_kb.toFixed(2))
                  }))}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#D5D9DE" />
                    <XAxis dataKey="name" tick={{ fontSize: 10 }} />
                    <YAxis tick={{ fontSize: 10 }} />
                    <Tooltip />
                    <Legend wrapperStyle={{ fontSize: '10px' }} />
                    <Bar dataKey="Time_ms" name="Time (ms)" fill="#0284c7" />
                    <Bar dataKey="Memory_KB" name="Memory (KB)" fill="#10b981" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="border rounded-[4px] p-3" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
              <div className="text-xs font-bold font-mono mb-2">Convergence History (log10 Relative Residual vs. Iteration)</div>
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

          {/* Solver Performance Matrix Table */}
          <div className="border rounded-[4px] overflow-x-auto" style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}>
            <table className="w-full text-left text-xs font-mono">
              <thead style={{ backgroundColor: 'var(--bg)', color: 'var(--muted)' }}>
                <tr>
                  <th className="p-2">Solver</th>
                  <th className="p-2">Method</th>
                  <th className="p-2">Time (ms)</th>
                  <th className="p-2">Memory (KB)</th>
                  <th className="p-2">Iterations</th>
                  <th className="p-2">Max ΔT vs Direct</th>
                  <th className="p-2">Efficiency</th>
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

      {/* STEP 04: SIMULATION HISTORY */}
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
                    <th className="p-2">Completed</th>
                    <th className="p-2">Model</th>
                    <th className="p-2">Grid / Voxels</th>
                    <th className="p-2">Linearity Dep.</th>
                    <th className="p-2">Direct (ms)</th>
                    <th className="p-2">CG (ms)</th>
                    <th className="p-2">GMRES(30) (ms)</th>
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
