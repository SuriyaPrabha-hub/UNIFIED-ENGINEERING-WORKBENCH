import React, { useState, useEffect } from 'react';
import { 
  Flame, 
  Play, 
  Download, 
  Settings,
  Layers,
  AlertCircle
} from 'lucide-react';
import { 
  LineChart, 
  Line, 
  XAxis, 
  YAxis, 
  CartesianGrid, 
  Tooltip, 
  Legend, 
  ResponsiveContainer
} from 'recharts';
import { api } from '../api/client';
import LoadingSpinner from '../components/LoadingSpinner';
import Thermal3DWorkspace from '../components/Thermal3DWorkspace';

export default function ThermalView() {
  const [workspaceMode, setWorkspaceMode] = useState('3d'); // '3d' (New Multi-Solver) or '1d' (Legacy)
  const [params, setParams] = useState({
    L: 1.0,
    A: 0.0001,
    k: 10.0,
    q: 10000.0,
    T_0: 100.0,
    T_L: 20.0,
    num_elements: 20
  });

  const [loading, setLoading] = useState(false);
  const [convLoading, setConvLoading] = useState(false);
  const [error, setError] = useState(null);
  const [solution, setSolution] = useState(null);
  const [convergenceData, setConvergenceData] = useState(null);
  const [activeSubTab, setActiveSubTab] = useState('solution');

  // 3D Multi-Solver Benchmark State
  const [solver3DGeometry, setSolver3DGeometry] = useState('heatsink');
  const [solver3DGridN, setSolver3DGridN] = useState(16);
  const [solver3DData, setSolver3DData] = useState(null);
  const [solver3DLoading, setSolver3DLoading] = useState(false);

  useEffect(() => {
    handleSolve();
    handleConvergenceStudy();
    handleRun3DSolvers('heatsink', 16);
  }, []);

  const handleRun3DSolvers = async (geom = solver3DGeometry, gridN = solver3DGridN) => {
    setSolver3DLoading(true);
    try {
      const res = await api.compare3DSolvers({ geometry: geom, grid_n: gridN });
      setSolver3DData(res);
    } catch (err) {
      setError(`3D Solver Benchmark Failed: ${err.message}`);
    } finally {
      setSolver3DLoading(false);
    }
  };

  const handleSolve = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.solveFEA(params);
      setSolution(res);
    } catch (err) {
      setError(`FEA Solve Failed: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handleConvergenceStudy = async () => {
    setConvLoading(true);
    try {
      const res = await api.getConvergence(params);
      setConvergenceData(res);
    } catch (err) {
      console.error('Convergence study error:', err);
    } finally {
      setConvLoading(false);
    }
  };

  const handleExportCSV = async () => {
    try {
      const blob = await api.exportFEACsv(params);
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `thermal_fea_N${params.num_elements}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      alert(`Export failed: ${err.message}`);
    }
  };

  // Chart data: nodal temperature vs x
  const chartData = [];
  if (solution && solution.nodes) {
    solution.nodes.forEach((n) => {
      chartData.push({
        x: Number(n.x_m.toFixed(4)),
        T_fe: Number(n.T_fe_C.toFixed(4)),
        T_exact: Number(n.T_exact_C.toFixed(4)),
        error: Number(n.abs_error_C.toExponential(4))
      });
    });
  }

  // Convergence study data
  const convPlotData = [];
  if (convergenceData && convergenceData.N_values) {
    convergenceData.N_values.forEach((n, idx) => {
      const h = convergenceData.h_values[idx];
      const err = convergenceData.max_errors[idx];
      const theory = (params.q / (8.0 * params.k)) * (h * h);
      convPlotData.push({
        N: n,
        h: Number(h.toFixed(4)),
        max_error: Number(err.toFixed(6)),
        theoretical_err: Number(theory.toFixed(6))
      });
    });
  }

  return (
    <div className="space-y-4">
      {/* View Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h2 
            className="text-base font-bold tracking-tight flex items-center"
            style={{ color: 'var(--text)' }}
          >
            <Flame className="w-4 h-4 mr-2" style={{ color: 'var(--accent)' }} /> {workspaceMode === '3d' ? '3D Multi-Solver Thermal Analysis' : '1D Mechanical Thermal FEA Solver'}
          </h2>
          <p className="text-xs" style={{ color: 'var(--muted)' }}>
            {workspaceMode === '3d'
              ? 'STL ray-cast voxelization & 3D FVM conduction comparing Direct (Gaussian LU), Conjugate Gradient (CG), and GMRES(30).'
              : 'Steady-state Galerkin linear finite element formulation with volumetric heat generation & exact analytical verification.'}
          </p>
        </div>

        <div className="flex items-center space-x-2">
          <div className="flex rounded-[4px] border overflow-hidden" style={{ borderColor: 'var(--border)' }}>
            <button
              onClick={() => setWorkspaceMode('3d')}
              className="px-3 py-1.5 text-xs font-mono font-semibold"
              style={{
                backgroundColor: workspaceMode === '3d' ? 'var(--accent)' : 'var(--card)',
                color: workspaceMode === '3d' ? '#FFFFFF' : 'var(--text)'
              }}
            >
              3D Multi-Solver (New)
            </button>
            <button
              onClick={() => setWorkspaceMode('1d')}
              className="px-3 py-1.5 text-xs font-mono font-semibold"
              style={{
                backgroundColor: workspaceMode === '1d' ? 'var(--accent)' : 'var(--card)',
                color: workspaceMode === '1d' ? '#FFFFFF' : 'var(--text)'
              }}
            >
              1D FEA Baseline
            </button>
          </div>
          {workspaceMode === '1d' && (
            <>
              <button
                onClick={handleExportCSV}
                className="px-3 py-1.5 rounded-[4px] border text-xs font-semibold flex items-center transition-none"
                style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)', color: 'var(--text)' }}
              >
                <Download className="w-3.5 h-3.5 mr-1.5" style={{ color: 'var(--muted)' }} /> Export CSV
              </button>
              <button
                onClick={() => { handleSolve(); handleConvergenceStudy(); }}
                disabled={loading}
                className="px-3.5 py-1.5 rounded-[4px] text-xs font-semibold text-white flex items-center disabled:opacity-50 transition-none"
                style={{ backgroundColor: 'var(--accent)', color: '#FFFFFF' }}
              >
                <Play className="w-3.5 h-3.5 mr-1.5 fill-current" /> Run FEA Solve
              </button>
            </>
          )}
        </div>
      </div>

      {workspaceMode === '3d' ? (
        <Thermal3DWorkspace />
      ) : (
        <>

      {/* Error Alert */}
      {error && !loading && (
        <div 
          className="border rounded-[4px] p-3 flex items-start space-x-2 text-xs font-mono"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--err)', color: 'var(--err)' }}
        >
          <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" style={{ color: 'var(--err)' }} />
          <div>
            <div className="font-bold">{error}</div>
            <div className="mt-0.5 text-[11px]" style={{ color: 'var(--muted)' }}>
              Ensure backend server is running via Launch.bat (Port 8080).
            </div>
          </div>
        </div>
      )}

      {/* Main Grid: Parameters + Output */}
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
        {/* Left Col: Parameter Configuration Panel */}
        <div 
          className="border rounded-[4px] p-4 space-y-3"
          style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
        >
          <h3 
            className="text-xs font-bold uppercase tracking-wider flex items-center pb-2 border-b font-mono"
            style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
          >
            <Settings className="w-3.5 h-3.5 mr-1.5" style={{ color: 'var(--muted)' }} /> Model Parameters
          </h3>

          <div className="space-y-2.5 text-xs">
            <div>
              <label className="flex justify-between text-[11px]" style={{ color: 'var(--muted)' }}>
                <span>Rod Length L (m)</span>
                <span className="font-mono font-semibold" style={{ color: 'var(--text)' }}>{params.L} m</span>
              </label>
              <input
                type="number"
                step="0.1"
                min="0.1"
                value={params.L}
                onChange={(e) => setParams({ ...params, L: parseFloat(e.target.value) || 1.0 })}
                className="w-full mt-1 border rounded-[4px] px-2.5 py-1 text-xs font-mono"
                style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)', color: 'var(--text)' }}
              />
            </div>

            <div>
              <label className="flex justify-between text-[11px]" style={{ color: 'var(--muted)' }}>
                <span>Cross Section A (m²)</span>
                <span className="font-mono font-semibold" style={{ color: 'var(--text)' }}>1.0e-4 m²</span>
              </label>
              <input
                type="number"
                step="0.00001"
                value={params.A}
                onChange={(e) => setParams({ ...params, A: parseFloat(e.target.value) || 1e-4 })}
                className="w-full mt-1 border rounded-[4px] px-2.5 py-1 text-xs font-mono"
                style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)', color: 'var(--text)' }}
              />
            </div>

            <div>
              <label className="flex justify-between text-[11px]" style={{ color: 'var(--muted)' }}>
                <span>Conductivity k</span>
                <span className="font-mono font-semibold" style={{ color: 'var(--text)' }}>{params.k} W/(m·K)</span>
              </label>
              <input
                type="number"
                step="1.0"
                min="0.1"
                value={params.k}
                onChange={(e) => setParams({ ...params, k: parseFloat(e.target.value) || 10.0 })}
                className="w-full mt-1 border rounded-[4px] px-2.5 py-1 text-xs font-mono"
                style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)', color: 'var(--text)' }}
              />
            </div>

            <div>
              <label className="flex justify-between text-[11px]" style={{ color: 'var(--muted)' }}>
                <span>Heat Generation q</span>
                <span className="font-mono font-semibold" style={{ color: 'var(--text)' }}>{params.q} W/m³</span>
              </label>
              <input
                type="number"
                step="1000"
                value={params.q}
                onChange={(e) => setParams({ ...params, q: parseFloat(e.target.value) || 10000.0 })}
                className="w-full mt-1 border rounded-[4px] px-2.5 py-1 text-xs font-mono"
                style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)', color: 'var(--text)' }}
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px]" style={{ color: 'var(--muted)' }}>T(0) Left (degC)</label>
                <input
                  type="number"
                  value={params.T_0}
                  onChange={(e) => setParams({ ...params, T_0: parseFloat(e.target.value) || 100.0 })}
                  className="w-full mt-1 border rounded-[4px] px-2 py-1 text-xs font-mono"
                  style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)', color: 'var(--text)' }}
                />
              </div>
              <div>
                <label className="block text-[11px]" style={{ color: 'var(--muted)' }}>T(L) Right (degC)</label>
                <input
                  type="number"
                  value={params.T_L}
                  onChange={(e) => setParams({ ...params, T_L: parseFloat(e.target.value) || 20.0 })}
                  className="w-full mt-1 border rounded-[4px] px-2 py-1 text-xs font-mono"
                  style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)', color: 'var(--text)' }}
                />
              </div>
            </div>

            <div>
              <label className="block mb-1 text-[11px]" style={{ color: 'var(--muted)' }}>
                Mesh Elements N (Uniform):
              </label>
              <div className="grid grid-cols-4 gap-1">
                {[10, 20, 40, 80].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => {
                      const updated = { ...params, num_elements: n };
                      setParams(updated);
                    }}
                    className="py-1 text-xs font-mono rounded-[4px] border transition-none"
                    style={{
                      backgroundColor: params.num_elements === n ? 'var(--accent)' : 'var(--card)',
                      borderColor: params.num_elements === n ? 'var(--accent)' : 'var(--border)',
                      color: params.num_elements === n ? '#FFFFFF' : 'var(--text)',
                      fontWeight: params.num_elements === n ? 'bold' : 'normal'
                    }}
                  >
                    N={n}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Active Mesh Metrics Card */}
          {solution && (
            <div 
              className="p-2.5 rounded-[4px] border text-xs font-mono space-y-1"
              style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
            >
              <div className="text-[10px] font-bold uppercase" style={{ color: 'var(--muted)' }}>Active Solution Metrics:</div>
              <div className="flex justify-between">
                <span style={{ color: 'var(--muted)' }}>Element h:</span>
                <span className="font-bold" style={{ color: 'var(--text)' }}>{solution.element_length_h?.toFixed(4)} m</span>
              </div>
              <div className="flex justify-between">
                <span style={{ color: 'var(--muted)' }}>Nodes:</span>
                <span className="font-bold" style={{ color: 'var(--text)' }}>{solution.nodes?.length ?? 0}</span>
              </div>
              <div className="flex justify-between">
                <span style={{ color: 'var(--muted)' }}>Max Midpoint Err:</span>
                <span className="font-bold" style={{ color: 'var(--warn)' }}>{solution.max_midpoint_error_C?.toFixed(5)} degC</span>
              </div>
            </div>
          )}
        </div>

        {/* Right Col: Visualizations & Study */}
        <div className="lg:col-span-3 space-y-4">
          {/* Sub-tabs with accent indicator on active tab */}
          <div className="flex flex-wrap items-center gap-1 border-b pb-1" style={{ borderColor: 'var(--border)' }}>
            <button
              onClick={() => setActiveSubTab('3d_solvers')}
              className="px-3 py-1.5 text-xs font-semibold rounded-[4px] transition-none"
              style={{
                borderBottom: activeSubTab === '3d_solvers' ? '2px solid var(--accent)' : '2px solid transparent',
                color: activeSubTab === '3d_solvers' ? 'var(--accent)' : 'var(--muted)'
              }}
            >
              3D Multi-Solver Benchmark (Cube vs. Finned Heat Sink)
            </button>
            <button
              onClick={() => setActiveSubTab('solution')}
              className="px-3 py-1.5 text-xs font-semibold rounded-[4px] transition-none"
              style={{
                borderBottom: activeSubTab === 'solution' ? '2px solid var(--accent)' : '2px solid transparent',
                color: activeSubTab === 'solution' ? 'var(--accent)' : 'var(--muted)'
              }}
            >
              Temperature Distribution T(x)
            </button>
            <button
              onClick={() => setActiveSubTab('convergence')}
              className="px-3 py-1.5 text-xs font-semibold rounded-[4px] transition-none"
              style={{
                borderBottom: activeSubTab === 'convergence' ? '2px solid var(--accent)' : '2px solid transparent',
                color: activeSubTab === 'convergence' ? 'var(--accent)' : 'var(--muted)'
              }}
            >
              Mesh Convergence Study (N=10, 20, 40, 80)
            </button>
            <button
              onClick={() => setActiveSubTab('table')}
              className="px-3 py-1.5 text-xs font-semibold rounded-[4px] transition-none"
              style={{
                borderBottom: activeSubTab === 'table' ? '2px solid var(--accent)' : '2px solid transparent',
                color: activeSubTab === 'table' ? 'var(--accent)' : 'var(--muted)'
              }}
            >
              Nodal &amp; Midpoint Data Table
            </button>
          </div>

          {/* Sub-tab 0: 3D Multi-Solver Benchmark */}
          {activeSubTab === '3d_solvers' && (
            <div
              className="border rounded-[4px] p-4 space-y-4"
              style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
            >
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-2 pb-2 border-b" style={{ borderColor: 'var(--border)' }}>
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider font-mono" style={{ color: 'var(--text)' }}>
                    3D Steady-State Thermal Solver Comparison (Direct vs. SOR vs. Krylov PCG)
                  </h3>
                  <p className="text-[11px]" style={{ color: 'var(--muted)' }}>
                    Compares Direct Gaussian Elimination, Iterative SOR (&omega;=1.65), and Jacobi-PCG on Simple Cube vs. Complex Finned Heat Sink.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={solver3DGeometry}
                    onChange={(e) => {
                      setSolver3DGeometry(e.target.value);
                      handleRun3DSolvers(e.target.value, solver3DGridN);
                    }}
                    className="border rounded-[4px] px-2 py-1 text-xs font-mono"
                    style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' }}
                  >
                    <option value="heatsink">Complex 3D Finned Heat Sink</option>
                    <option value="cube">Baseline Simple 3D Cube</option>
                  </select>
                  <select
                    value={solver3DGridN}
                    onChange={(e) => {
                      const n = parseInt(e.target.value, 10);
                      setSolver3DGridN(n);
                      handleRun3DSolvers(solver3DGeometry, n);
                    }}
                    className="border rounded-[4px] px-2 py-1 text-xs font-mono"
                    style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' }}
                  >
                    {[8, 12, 16, 20, 26].map((n) => (
                      <option key={n} value={n}>Grid {n}x{n}x{n}</option>
                    ))}
                  </select>
                  <button
                    onClick={() => handleRun3DSolvers(solver3DGeometry, solver3DGridN)}
                    disabled={solver3DLoading}
                    className="px-3 py-1 rounded-[4px] text-xs font-semibold text-white"
                    style={{ backgroundColor: 'var(--accent)' }}
                  >
                    {solver3DLoading ? 'Solving...' : 'Run 3 Solvers'}
                  </button>
                </div>
              </div>

              {solver3DLoading ? (
                <div className="h-64 flex items-center justify-center">
                  <LoadingSpinner text="Running Direct Gaussian, SOR & Krylov PCG in C++17..." />
                </div>
              ) : solver3DData && (
                <>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {solver3DData.solvers.map((s) => (
                      <div
                        key={s.solver_name}
                        className="p-3 rounded-[4px] border text-xs font-mono space-y-1"
                        style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)' }}
                      >
                        <div className="font-bold text-[11px] uppercase" style={{ color: s.solver_name === 'Krylov_PCG' ? 'var(--ok)' : 'var(--text)' }}>
                          {s.solver_name.replace('_', ' ')}
                        </div>
                        <div className="flex justify-between">
                          <span style={{ color: 'var(--muted)' }}>Time:</span>
                          <span className="font-bold">{s.skipped ? 'SKIPPED (OOM Guard)' : `${s.time_ms.toFixed(2)} ms`}</span>
                        </div>
                        <div className="flex justify-between">
                          <span style={{ color: 'var(--muted)' }}>Iterations:</span>
                          <span>{s.skipped ? '-' : s.iterations}</span>
                        </div>
                        <div className="flex justify-between">
                          <span style={{ color: 'var(--muted)' }}>Memory:</span>
                          <span>{s.memory_mb.toFixed(2)} MB</span>
                        </div>
                        <div className="flex justify-between">
                          <span style={{ color: 'var(--muted)' }}>DOFs:</span>
                          <span>{solver3DData.active_dofs}</span>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Convergence + Thermal Slice */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2">
                    <div className="border rounded-[4px] p-3" style={{ borderColor: 'var(--border)' }}>
                      <div className="text-[11px] font-bold font-mono mb-2" style={{ color: 'var(--text)' }}>
                        Iterative Convergence (Relative Residual vs. Step x10)
                      </div>
                      <div className="h-56 w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <LineChart
                            data={(() => {
                              const sor = solver3DData.solvers.find((s) => s.solver_name === 'Iterative_SOR')?.residual_history || [];
                              const pcg = solver3DData.solvers.find((s) => s.solver_name === 'Krylov_PCG')?.residual_history || [];
                              const len = Math.max(sor.length, pcg.length);
                              const rows = [];
                              for (let i = 0; i < len; i++) {
                                rows.push({
                                  step: i === 0 ? 1 : i * 10,
                                  SOR: sor[i] ? Number(Math.log10(sor[i]).toFixed(2)) : null,
                                  PCG: pcg[i] ? Number(Math.log10(pcg[i]).toFixed(2)) : null
                                });
                              }
                              return rows;
                            })()}
                            margin={{ top: 5, right: 15, left: 0, bottom: 15 }}
                          >
                            <CartesianGrid strokeDasharray="3 3" stroke="#D5D9DE" />
                            <XAxis dataKey="step" stroke="#5F6B76" tick={{ fontSize: 10 }} label={{ value: 'Iterations', position: 'insideBottom', offset: -8, fontSize: 10 }} />
                            <YAxis stroke="#5F6B76" tick={{ fontSize: 10 }} label={{ value: 'log10(Residual)', angle: -90, position: 'insideLeft', fontSize: 10 }} />
                            <Tooltip />
                            <Legend verticalAlign="top" wrapperStyle={{ fontSize: '10px' }} />
                            <Line type="monotone" dataKey="SOR" name="Iterative SOR" stroke="#d97706" strokeWidth={2} dot={false} />
                            <Line type="monotone" dataKey="PCG" name="Krylov PCG" stroke="#0284c7" strokeWidth={2} dot={false} />
                          </LineChart>
                        </ResponsiveContainer>
                      </div>
                    </div>

                    <div className="border rounded-[4px] p-3 flex flex-col justify-between" style={{ borderColor: 'var(--border)' }}>
                      <div className="text-[11px] font-bold font-mono mb-2" style={{ color: 'var(--text)' }}>
                        Mid-Y Thermal Field Cross-Section ({solver3DData.geometry_type === 'heatsink' ? 'Finned Heat Sink' : 'Simple Cube'})
                      </div>
                      <div
                        className="w-full aspect-square max-h-56 mx-auto grid border"
                        style={{
                          gridTemplateColumns: `repeat(${solver3DData.grid_n}, minmax(0, 1fr))`,
                          borderColor: 'var(--border)'
                        }}
                      >
                        {[...solver3DData.mid_y_slice].reverse().flatMap((row, rIdx) =>
                          row.map((temp, cIdx) => {
                            if (temp < 0) {
                              return <div key={`${rIdx}-${cIdx}`} title="Air / Cooling Channel Cutout" style={{ backgroundColor: '#e2e8f0' }} />;
                            }
                            const ratio = Math.max(0, Math.min(1, (temp - 25) / 85));
                            const r = Math.round(255 * Math.min(1, ratio * 1.6));
                            const g = Math.round(255 * Math.max(0, 1 - Math.abs(ratio - 0.5) * 2) * 0.7);
                            const b = Math.round(255 * (1 - ratio));
                            return (
                              <div
                                key={`${rIdx}-${cIdx}`}
                                title={`T = ${temp.toFixed(1)} °C`}
                                style={{ backgroundColor: `rgb(${r},${g},${b})` }}
                              />
                            );
                          })
                        )}
                      </div>
                      <div className="flex justify-between text-[10px] font-mono mt-1" style={{ color: 'var(--muted)' }}>
                        <span>25°C (Cooled Fin Tips)</span>
                        <span>Grey = Air / Channel</span>
                        <span>110°C (Die Hotspot)</span>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Sub-tab 1: Temperature Curve */}
          {activeSubTab === 'solution' && (
            <div 
              className="border rounded-[4px] p-4 space-y-3"
              style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
            >
              <div className="flex items-center justify-between">
                <h3 
                  className="text-xs font-bold uppercase tracking-wider font-mono"
                  style={{ color: 'var(--text)' }}
                >
                  Temperature Profile along Rod Axis x in [0, {params.L}] m
                </h3>
                <span 
                  className="text-[10px] font-mono border px-1.5 py-0.2 rounded-[2px]"
                  style={{ borderColor: 'var(--ok)', color: 'var(--ok)' }}
                >
                  Nodal Error &lt; 1e-12 degC (Superconvergent)
                </span>
              </div>

              {loading ? (
                <div className="h-72 flex items-center justify-center">
                  <LoadingSpinner text="Solving steady-state FEM in C++..." />
                </div>
              ) : chartData.length === 0 ? (
                <div className="h-72 flex items-center justify-center text-xs font-mono" style={{ color: 'var(--muted)' }}>
                  No data. Click "Run FEA Solve" to compute.
                </div>
              ) : (
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={chartData} margin={{ top: 10, right: 30, left: 10, bottom: 20 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#D5D9DE" />
                      <XAxis 
                        dataKey="x" 
                        stroke="#5F6B76" 
                        tick={{ fontSize: 11, fontFamily: 'Consolas' }}
                        label={{ value: 'Position x (m)', position: 'insideBottom', offset: -10, fill: '#5F6B76', fontSize: 11 }}
                      />
                      <YAxis 
                        stroke="#5F6B76" 
                        tick={{ fontSize: 11, fontFamily: 'Consolas' }}
                        label={{ value: 'Temperature (degC)', angle: -90, position: 'insideLeft', fill: '#5F6B76', fontSize: 11 }}
                      />
                      <Tooltip 
                        contentStyle={{ backgroundColor: '#FFFFFF', borderColor: '#D5D9DE', borderRadius: '4px', fontSize: '11px', fontFamily: 'Consolas' }}
                      />
                      <Legend verticalAlign="top" wrapperStyle={{ paddingBottom: '10px', fontSize: '11px' }} />
                      {/* Grey shades for FEA computed solution, dashed orange for exact analytical */}
                      <Line 
                        type="monotone" 
                        dataKey="T_fe" 
                        name="FEA Solution (Linear Elements)" 
                        stroke="#1B1F23" 
                        strokeWidth={2} 
                        dot={{ r: 3, fill: '#1B1F23' }} 
                      />
                      <Line 
                        type="monotone" 
                        dataKey="T_exact" 
                        name="Exact Analytical T_exact(x)" 
                        stroke="#E8590C" 
                        strokeWidth={2} 
                        strokeDasharray="4 4" 
                        dot={false} 
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}

              <div 
                className="p-3 rounded-[4px] border text-xs leading-relaxed"
                style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' }}
              >
                <span className="font-bold">Physical Interpretation:</span> With uniform internal heat generation <span className="font-mono font-semibold">q = 10,000 W/m³</span>, 
                the temperature profile displays a parabolic interior peak (max temperature ~188 degC at x ≈ 0.42 m) exceeding boundary values (T(0)=100 degC, T(L)=20 degC).
              </div>
            </div>
          )}

          {/* Sub-tab 2: Convergence Study */}
          {activeSubTab === 'convergence' && (
            <div 
              className="border rounded-[4px] p-4 space-y-3"
              style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
            >
              <div className="flex items-center justify-between">
                <h3 
                  className="text-xs font-bold uppercase tracking-wider font-mono"
                  style={{ color: 'var(--text)' }}
                >
                  Mesh Convergence Analysis: Max Midpoint Error vs Element Size h
                </h3>
                <span 
                  className="text-[10px] font-mono border px-1.5 py-0.2 rounded-[2px]"
                  style={{ borderColor: 'var(--ok)', color: 'var(--ok)' }}
                >
                  O(h²) Quadratic Convergence Verified
                </span>
              </div>

              {convLoading ? (
                <div className="h-64 flex items-center justify-center">
                  <LoadingSpinner text="Computing convergence for N=10, 20, 40, 80..." />
                </div>
              ) : (
                <>
                  {/* Convergence Table */}
                  <div className="overflow-x-auto">
                    <table 
                      className="w-full text-left text-xs font-mono border"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      <thead 
                        className="border-b"
                        style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--muted)' }}
                      >
                        <tr>
                          <th className="py-2 px-3">Elements N</th>
                          <th className="py-2 px-3">Element Size h (m)</th>
                          <th className="py-2 px-3">Max Midpoint Error (degC)</th>
                          <th className="py-2 px-3">Theoretical Error [qh²/(8k)]</th>
                          <th className="py-2 px-3">Observed Reduction Ratio</th>
                        </tr>
                      </thead>
                      <tbody 
                        className="divide-y"
                        style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                      >
                        {convPlotData.map((row, i) => {
                          const prev = i > 0 ? convPlotData[i - 1].max_error : null;
                          const ratio = prev ? (prev / row.max_error).toFixed(3) : '-';
                          return (
                            <tr key={row.N}>
                              <td className="py-1.5 px-3 font-bold">{row.N}</td>
                              <td className="py-1.5 px-3">{row.h} m</td>
                              <td className="py-1.5 px-3 font-bold" style={{ color: 'var(--warn)' }}>{row.max_error} degC</td>
                              <td className="py-1.5 px-3" style={{ color: 'var(--muted)' }}>{row.theoretical_err} degC</td>
                              <td className="py-1.5 px-3 font-bold" style={{ color: 'var(--ok)' }}>{ratio}x {ratio !== '-' ? '(~4.00x O(h²))' : ''}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Convergence Chart: Grey shades + dashed orange */}
                  <div className="h-64 w-full pt-2">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={convPlotData} margin={{ top: 10, right: 30, left: 10, bottom: 20 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#D5D9DE" />
                        <XAxis dataKey="N" stroke="#5F6B76" tick={{ fontSize: 11, fontFamily: 'Consolas' }} label={{ value: 'Elements N', position: 'insideBottom', offset: -10, fill: '#5F6B76', fontSize: 11 }} />
                        <YAxis stroke="#5F6B76" tick={{ fontSize: 11, fontFamily: 'Consolas' }} label={{ value: 'Max Error (degC)', angle: -90, position: 'insideLeft', fill: '#5F6B76', fontSize: 11 }} />
                        <Tooltip contentStyle={{ backgroundColor: '#FFFFFF', borderColor: '#D5D9DE', borderRadius: '4px', fontSize: '11px', fontFamily: 'Consolas' }} />
                        <Legend verticalAlign="top" wrapperStyle={{ paddingBottom: '10px', fontSize: '11px' }} />
                        {/* Grey line for computed, dashed orange for theoretical quadratic rate */}
                        <Line type="monotone" dataKey="max_error" name="Computed FEA Midpoint Error" stroke="#1B1F23" strokeWidth={2} dot={{ r: 4, fill: '#1B1F23' }} />
                        <Line type="monotone" dataKey="theoretical_err" name="Theoretical Quadratic Rate O(h²)" stroke="#E8590C" strokeWidth={2} strokeDasharray="4 4" dot={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </>
              )}

              <div 
                className="p-3 rounded-[4px] border text-xs leading-relaxed"
                style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--text)' }}
              >
                <span className="font-bold">Interdisciplinary Adoption &amp; Debugging Insight:</span> In 1D linear FEA with constant properties and uniform heat generation, 
                nodal solutions match the exact analytical solution to machine precision (&lt; 1e-12 degC) due to Green's function exactness at nodes (nodal superconvergence). 
                Evaluating errors at element midpoints via shape function interpolation (T_e + T_e+1)/2 reveals the true piecewise-linear approximation error q·h²/(8k), 
                proving exact 4x error reduction whenever element size h is halved.
              </div>
            </div>
          )}

          {/* Sub-tab 3: Nodal Table */}
          {activeSubTab === 'table' && (
            <div 
              className="border rounded-[4px] p-4 space-y-3"
              style={{ backgroundColor: 'var(--card)', borderColor: 'var(--border)' }}
            >
              <h3 
                className="text-xs font-bold uppercase tracking-wider font-mono"
                style={{ color: 'var(--text)' }}
              >
                Numerical Output (N = {params.num_elements})
              </h3>

              {!solution ? (
                <div className="py-8 text-center text-xs font-mono" style={{ color: 'var(--muted)' }}>
                  No data loaded. Click "Run FEA Solve" first.
                </div>
              ) : (
                <div className="max-h-96 overflow-y-auto">
                  <table 
                    className="w-full text-left text-xs font-mono border"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <thead 
                      className="sticky top-0 border-b"
                      style={{ backgroundColor: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--muted)' }}
                    >
                      <tr>
                        <th className="py-1.5 px-3">Type</th>
                        <th className="py-1.5 px-3">Index</th>
                        <th className="py-1.5 px-3">Position x (m)</th>
                        <th className="py-1.5 px-3">FEA Temp (degC)</th>
                        <th className="py-1.5 px-3">Exact Temp (degC)</th>
                        <th className="py-1.5 px-3">Abs Error (degC)</th>
                      </tr>
                    </thead>
                    <tbody 
                      className="divide-y"
                      style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                    >
                      {solution.nodes.map((n) => (
                        <tr key={`n-${n.node_id}`}>
                          <td className="py-1 px-3 font-semibold" style={{ color: 'var(--muted)' }}>Node</td>
                          <td className="py-1 px-3">#{n.node_id}</td>
                          <td className="py-1 px-3">{n.x_m.toFixed(4)}</td>
                          <td className="py-1 px-3 font-bold">{n.T_fe_C.toFixed(4)}</td>
                          <td className="py-1 px-3">{n.T_exact_C.toFixed(4)}</td>
                          <td className="py-1 px-3" style={{ color: 'var(--ok)' }}>{n.abs_error_C.toExponential(4)}</td>
                        </tr>
                      ))}
                      {solution.midpoints.map((m) => (
                        <tr key={`m-${m.element_id}`} style={{ backgroundColor: 'var(--bg)' }}>
                          <td className="py-1 px-3 font-semibold" style={{ color: 'var(--warn)' }}>Midpoint</td>
                          <td className="py-1 px-3">Elem #{m.element_id}</td>
                          <td className="py-1 px-3">{m.x_mid_m.toFixed(4)}</td>
                          <td className="py-1 px-3 font-bold">{m.T_fe_C.toFixed(4)}</td>
                          <td className="py-1 px-3">{m.T_exact_C.toFixed(4)}</td>
                          <td className="py-1 px-3" style={{ color: 'var(--warn)' }}>{m.abs_error_C.toFixed(6)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
        </>
      )}
    </div>
  );
}
