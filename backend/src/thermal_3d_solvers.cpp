#include "thermal_3d_solvers.hpp"
#include <cmath>
#include <chrono>
#include <algorithm>

namespace workbench {

nlohmann::json Solver3DMetrics::toJson() const {
    return {
        {"solver_name", solver_name},
        {"time_ms", time_ms},
        {"iterations", iterations},
        {"final_residual", final_residual},
        {"memory_mb", memory_mb},
        {"skipped", skipped},
        {"residual_history", residual_history}
    };
}

nlohmann::json Solver3DComparisonResult::toJson() const {
    nlohmann::json solvers_json = nlohmann::json::array();
    for (const auto& s : solvers) {
        solvers_json.push_back(s.toJson());
    }
    return {
        {"geometry_type", geometry_type},
        {"grid_n", grid_n},
        {"active_dofs", active_dofs},
        {"solvers", solvers_json},
        {"mid_y_slice", mid_y_slice}
    };
}

namespace {

struct Grid3D {
    int nx, ny, nz;
    double dx, dy, dz, k;
    std::vector<int> active, is_dirichlet, node_to_dof;
    std::vector<double> T_bc, q_vol;
    int num_dofs = 0;

    int idx(int i, int j, int k_idx) const { return (k_idx * ny + j) * nx + i; }

    void buildDofMap() {
        node_to_dof.assign(nx * ny * nz, -1);
        num_dofs = 0;
        for (int k_idx = 0; k_idx < nz; ++k_idx)
            for (int j = 0; j < ny; ++j)
                for (int i = 0; i < nx; ++i) {
                    int id = idx(i, j, k_idx);
                    if (active[id] && !is_dirichlet[id]) node_to_dof[id] = num_dofs++;
                }
    }
};

Grid3D makeCube(int N) {
    Grid3D g{N, N, N, 0.1 / (N - 1), 0.1 / (N - 1), 0.1 / (N - 1), 200.0};
    int total = N * N * N;
    g.active.assign(total, 1);
    g.is_dirichlet.assign(total, 0);
    g.T_bc.assign(total, 25.0);
    g.q_vol.assign(total, 5.0e5);
    for (int k_idx = 0; k_idx < N; ++k_idx)
        for (int j = 0; j < N; ++j)
            for (int i = 0; i < N; ++i) {
                int id = g.idx(i, j, k_idx);
                if (k_idx == 0) { g.is_dirichlet[id] = 1; g.T_bc[id] = 100.0; }
                else if (k_idx == N - 1) { g.is_dirichlet[id] = 1; g.T_bc[id] = 25.0; }
            }
    g.buildDofMap();
    return g;
}

Grid3D makeFinnedHeatSink(int N) {
    Grid3D g{N, N, N, 0.12 / (N - 1), 0.12 / (N - 1), 0.08 / (N - 1), 200.0};
    int total = N * N * N;
    g.active.assign(total, 0);
    g.is_dirichlet.assign(total, 0);
    g.T_bc.assign(total, 25.0);
    g.q_vol.assign(total, 0.0);

    int base_z = std::max(2, N / 3);
    for (int k_idx = 0; k_idx < N; ++k_idx) {
        for (int j = 0; j < N; ++j) {
            for (int i = 0; i < N; ++i) {
                int id = g.idx(i, j, k_idx);
                bool solid = false;
                if (k_idx <= base_z) {
                    solid = true;
                    if (k_idx >= 1 && k_idx <= base_z - 1 &&
                        j >= N / 3 && j <= 2 * N / 3 &&
                        i >= N / 4 && i <= 3 * N / 4) {
                        solid = false;
                    }
                } else {
                    int fin_period = std::max(2, N / 4);
                    if ((i % fin_period) < std::max(1, fin_period / 2)) solid = true;
                }
                if (solid) {
                    g.active[id] = 1;
                    if (k_idx == 0 && i >= N / 4 && i <= 3 * N / 4 && j >= N / 4 && j <= 3 * N / 4) {
                        g.is_dirichlet[id] = 1; g.T_bc[id] = 110.0;
                    } else if (k_idx == 0) {
                        g.q_vol[id] = 2.0e6;
                    }
                    if (k_idx == N - 1) { g.is_dirichlet[id] = 1; g.T_bc[id] = 25.0; }
                }
            }
        }
    }
    g.buildDofMap();
    return g;
}

struct SparseRow {
    std::vector<int> cols;
    std::vector<double> vals;
    double diag = 0.0;
};

void assemble(const Grid3D& g, std::vector<SparseRow>& A, std::vector<double>& b) {
    int M = g.num_dofs;
    A.assign(M, SparseRow{});
    b.assign(M, 0.0);
    double cx = g.k / (g.dx * g.dx), cy = g.k / (g.dy * g.dy), cz = g.k / (g.dz * g.dz);
    const int di[6] = {-1, 1, 0, 0, 0, 0}, dj[6] = {0, 0, -1, 1, 0, 0}, dk[6] = {0, 0, 0, 0, -1, 1};
    const double coeff[6] = {cx, cx, cy, cy, cz, cz};

    for (int k_idx = 0; k_idx < g.nz; ++k_idx)
        for (int j = 0; j < g.ny; ++j)
            for (int i = 0; i < g.nx; ++i) {
                int id = g.idx(i, j, k_idx), row = g.node_to_dof[id];
                if (row < 0) continue;
                double diag = 0.0, rhs = g.q_vol[id];
                for (int d = 0; d < 6; ++d) {
                    int ni = i + di[d], nj = j + dj[d], nk = k_idx + dk[d];
                    if (ni < 0 || ni >= g.nx || nj < 0 || nj >= g.ny || nk < 0 || nk >= g.nz) continue;
                    int nid = g.idx(ni, nj, nk);
                    if (!g.active[nid]) continue;
                    diag += coeff[d];
                    if (g.is_dirichlet[nid]) rhs += coeff[d] * g.T_bc[nid];
                    else { A[row].cols.push_back(g.node_to_dof[nid]); A[row].vals.push_back(-coeff[d]); }
                }
                A[row].diag = diag;
                A[row].cols.push_back(row);
                A[row].vals.push_back(diag);
                b[row] = rhs;
            }
}

double residualNorm(const std::vector<SparseRow>& A, const std::vector<double>& x, const std::vector<double>& b) {
    double sum_sq = 0.0;
    for (size_t r = 0; r < A.size(); ++r) {
        double Ax = 0.0;
        for (size_t k = 0; k < A[r].cols.size(); ++k) Ax += A[r].vals[k] * x[A[r].cols[k]];
        double d = b[r] - Ax;
        sum_sq += d * d;
    }
    return std::sqrt(sum_sq);
}

Solver3DMetrics runDirect(const Grid3D& g, const std::vector<SparseRow>& A, const std::vector<double>& b) {
    Solver3DMetrics m{"Direct_Gaussian"};
    int M = g.num_dofs;
    m.memory_mb = (static_cast<double>(M) * M * sizeof(double)) / (1024.0 * 1024.0);
    if (M > 3500) { m.skipped = true; return m; }

    auto t0 = std::chrono::high_resolution_clock::now();
    std::vector<double> mat(static_cast<size_t>(M) * M, 0.0), rhs = b;
    for (int r = 0; r < M; ++r)
        for (size_t k = 0; k < A[r].cols.size(); ++k)
            mat[static_cast<size_t>(r) * M + A[r].cols[k]] = A[r].vals[k];

    for (int k = 0; k < M; ++k) {
        int piv = k;
        double maxv = std::abs(mat[static_cast<size_t>(k) * M + k]);
        for (int i = k + 1; i < M; ++i) {
            double v = std::abs(mat[static_cast<size_t>(i) * M + k]);
            if (v > maxv) { maxv = v; piv = i; }
        }
        if (piv != k) {
            for (int j = k; j < M; ++j) std::swap(mat[static_cast<size_t>(k) * M + j], mat[static_cast<size_t>(piv) * M + j]);
            std::swap(rhs[k], rhs[piv]);
        }
        double diag = mat[static_cast<size_t>(k) * M + k];
        if (std::abs(diag) < 1e-15) continue;
        for (int i = k + 1; i < M; ++i) {
            double f = mat[static_cast<size_t>(i) * M + k] / diag;
            if (f == 0.0) continue;
            for (int j = k; j < M; ++j) mat[static_cast<size_t>(i) * M + j] -= f * mat[static_cast<size_t>(k) * M + j];
            rhs[i] -= f * rhs[k];
        }
    }
    std::vector<double> x(M, 0.0);
    for (int i = M - 1; i >= 0; --i) {
        double s = rhs[i];
        for (int j = i + 1; j < M; ++j) s -= mat[static_cast<size_t>(i) * M + j] * x[j];
        x[i] = s / mat[static_cast<size_t>(i) * M + i];
    }
    auto t1 = std::chrono::high_resolution_clock::now();
    m.time_ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
    m.iterations = 1;
    m.final_residual = residualNorm(A, x, b);
    return m;
}

Solver3DMetrics runSOR(const Grid3D& g, const std::vector<SparseRow>& A, const std::vector<double>& b, double omega = 1.65) {
    Solver3DMetrics m{"Iterative_SOR"};
    int M = g.num_dofs;
    m.memory_mb = (M * 7.0 * 12.0 + M * 8.0 * 2.0) / (1024.0 * 1024.0);
    std::vector<double> x(M, 25.0);
    double b_norm = 0.0;
    for (double v : b) b_norm += v * v;
    b_norm = std::max(1e-12, std::sqrt(b_norm));

    auto t0 = std::chrono::high_resolution_clock::now();
    int iter = 0;
    for (iter = 1; iter <= 10000; ++iter) {
        for (int r = 0; r < M; ++r) {
            double sig = 0.0;
            for (size_t k = 0; k < A[r].cols.size(); ++k) {
                int c = A[r].cols[k];
                if (c != r) sig += A[r].vals[k] * x[c];
            }
            x[r] = (1.0 - omega) * x[r] + omega * ((b[r] - sig) / A[r].diag);
        }
        if (iter % 10 == 0 || iter == 1) {
            double rel = residualNorm(A, x, b) / b_norm;
            m.residual_history.push_back(rel);
            if (rel < 1e-6) break;
        }
    }
    auto t1 = std::chrono::high_resolution_clock::now();
    m.time_ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
    m.iterations = iter;
    m.final_residual = residualNorm(A, x, b);
    return m;
}

Solver3DMetrics runPCG(const Grid3D& g, const std::vector<SparseRow>& A, const std::vector<double>& b, std::vector<double>& x_out) {
    Solver3DMetrics m{"Krylov_PCG"};
    int M = g.num_dofs;
    m.memory_mb = (M * 7.0 * 12.0 + M * 8.0 * 5.0) / (1024.0 * 1024.0);
    x_out.assign(M, 25.0);
    std::vector<double> r(M), z(M), p(M), Ap(M);
    double b_norm = 0.0;
    for (double v : b) b_norm += v * v;
    b_norm = std::max(1e-12, std::sqrt(b_norm));

    auto t0 = std::chrono::high_resolution_clock::now();
    for (int i = 0; i < M; ++i) {
        double Ax = 0.0;
        for (size_t k = 0; k < A[i].cols.size(); ++k) Ax += A[i].vals[k] * x_out[A[i].cols[k]];
        r[i] = b[i] - Ax;
        z[i] = r[i] / A[i].diag;
        p[i] = z[i];
    }
    double rz_old = 0.0;
    for (int i = 0; i < M; ++i) rz_old += r[i] * z[i];

    int iter = 0;
    for (iter = 1; iter <= 10000; ++iter) {
        double pAp = 0.0;
        for (int i = 0; i < M; ++i) {
            double val = 0.0;
            for (size_t k = 0; k < A[i].cols.size(); ++k) val += A[i].vals[k] * p[A[i].cols[k]];
            Ap[i] = val;
            pAp += p[i] * val;
        }
        double alpha = rz_old / (pAp + 1e-30);
        double r_sq = 0.0;
        for (int i = 0; i < M; ++i) {
            x_out[i] += alpha * p[i];
            r[i] -= alpha * Ap[i];
            r_sq += r[i] * r[i];
        }
        double rel = std::sqrt(r_sq) / b_norm;
        if (iter % 10 == 0 || iter == 1 || rel < 1e-6) m.residual_history.push_back(rel);
        if (rel < 1e-6) break;

        double rz_new = 0.0;
        for (int i = 0; i < M; ++i) { z[i] = r[i] / A[i].diag; rz_new += r[i] * z[i]; }
        double beta = rz_new / (rz_old + 1e-30);
        for (int i = 0; i < M; ++i) p[i] = z[i] + beta * p[i];
        rz_old = rz_new;
    }
    auto t1 = std::chrono::high_resolution_clock::now();
    m.time_ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
    m.iterations = iter;
    m.final_residual = residualNorm(A, x_out, b);
    return m;
}

} // namespace

Solver3DComparisonResult Thermal3DSolverSuite::compareSolvers(const std::string& geometry, int grid_n) {
    int N = std::max(6, std::min(30, grid_n));
    Grid3D g = (geometry == "cube") ? makeCube(N) : makeFinnedHeatSink(N);
    std::vector<SparseRow> A;
    std::vector<double> b, x_pcg;
    assemble(g, A, b);

    Solver3DComparisonResult res;
    res.geometry_type = (geometry == "cube") ? "cube" : "heatsink";
    res.grid_n = N;
    res.active_dofs = g.num_dofs;
    res.solvers.push_back(runDirect(g, A, b));
    res.solvers.push_back(runSOR(g, A, b));
    res.solvers.push_back(runPCG(g, A, b, x_pcg));

    int j = N / 2;
    res.mid_y_slice.assign(N, std::vector<double>(N, -1.0));
    for (int k_idx = 0; k_idx < N; ++k_idx) {
        for (int i = 0; i < N; ++i) {
            int id = g.idx(i, j, k_idx);
            if (!g.active[id]) res.mid_y_slice[k_idx][i] = -1.0;
            else if (g.is_dirichlet[id]) res.mid_y_slice[k_idx][i] = g.T_bc[id];
            else res.mid_y_slice[k_idx][i] = x_pcg[g.node_to_dof[id]];
        }
    }
    return res;
}

} // namespace workbench
