#include "thermal_3d_solvers.hpp"
#include "geometry_parser.hpp"
#include <cmath>
#include <chrono>
#include <algorithm>
#include <sstream>
#include <iomanip>
#include <numeric>

namespace workbench {

nlohmann::json Solver3DMetrics::toJson() const {
    return {
        {"solver_name", solver_name},
        {"method", method},
        {"time_ms", time_ms},
        {"memory_kb", memory_kb},
        {"iterations", iterations},
        {"final_residual", final_residual},
        {"max_delta_T_vs_direct", max_delta_T_vs_direct},
        {"converged", converged},
        {"skipped", skipped},
        {"efficiency_note", efficiency_note},
        {"residual_history", residual_history}
    };
}

nlohmann::json Solver3DComparisonResult::toJson() const {
    nlohmann::json solvers_json = nlohmann::json::array();
    for (const auto& s : solvers) solvers_json.push_back(s.toJson());

    nlohmann::json slices_json = nlohmann::json::array();
    for (const auto& sl : x_slices) {
        slices_json.push_back({{"x_m", sl.x_m}, {"avg_T_C", sl.avg_T_C}, {"qx_W_m2", sl.qx_W_m2}});
    }

    nlohmann::json vox_json = nlohmann::json::array();
    for (const auto& v : voxels) {
        vox_json.push_back({
            {"x", v.x_mm}, {"y", v.y_mm}, {"z", v.z_mm},
            {"T_direct", v.T_direct}, {"T_cg", v.T_cg}, {"T_gmres", v.T_gmres}
        });
    }

    return {
        {"geometry_type", geometry_type},
        {"geometry_label", geometry_label},
        {"triangle_count", triangle_count},
        {"size_mm", {size_x_mm, size_y_mm, size_z_mm}},
        {"grid_dims", {nx, ny, nz}},
        {"occupied_voxels", occupied_voxels},
        {"unknowns", unknowns},
        {"min_T", min_T},
        {"max_T", max_T},
        {"mean_T", mean_T},
        {"max_linearity_departure_C", max_linearity_departure_C},
        {"heat_in_W", heat_in_W},
        {"heat_out_W", heat_out_W},
        {"heat_generated_W", heat_generated_W},
        {"energy_balance_error", energy_balance_error},
        {"solvers", solvers_json},
        {"x_slices", slices_json},
        {"voxels", vox_json},
        {"mid_y_slice", mid_y_slice},
        {"generated_stl", generated_stl}
    };
}

std::string Solver3DComparisonResult::toCsv() const {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(6);
    oss << "# 3D Multi-Solver Thermal Comparison Report\n";
    oss << "# Geometry," << geometry_label << " (" << geometry_type << ")\n";
    oss << "# Triangles," << triangle_count << ",Dimensions_mm," << size_x_mm << "x" << size_y_mm << "x" << size_z_mm << "\n";
    oss << "# Grid," << nx << "x" << ny << "x" << nz << ",Occupied_Voxels," << occupied_voxels << ",Unknowns," << unknowns << "\n";
    oss << "# Min_T_C," << min_T << ",Max_T_C," << max_T << ",Mean_T_C," << mean_T << ",Max_Linearity_Departure_C," << max_linearity_departure_C << "\n";
    oss << "# Heat_In_W," << heat_in_W << ",Heat_Out_W," << heat_out_W << ",Heat_Gen_W," << heat_generated_W << ",Energy_Balance_Error," << std::scientific << energy_balance_error << "\n\n";

    oss << "Solver,Method,Time_ms,Memory_KB,Iterations,Final_Residual,Max_Delta_T_vs_Direct_C,Converged,Skipped\n";
    for (const auto& s : solvers) {
        oss << s.solver_name << ",\"" << s.method << "\","
            << std::fixed << std::setprecision(6) << s.time_ms << ","
            << std::setprecision(3) << s.memory_kb << ","
            << s.iterations << ","
            << std::scientific << std::setprecision(6) << s.final_residual << ","
            << s.max_delta_T_vs_direct << ","
            << (s.converged ? "true" : "false") << ","
            << (s.skipped ? "true" : "false") << "\n";
    }

    oss << "\nX_m,Slice_Avg_Temp_C,Axial_Heat_Flux_qx_W_m2\n";
    for (const auto& sl : x_slices) {
        oss << std::fixed << std::setprecision(6) << sl.x_m << "," << sl.avg_T_C << "," << sl.qx_W_m2 << "\n";
    }
    return oss.str();
}

namespace {

struct Vec3d {
    double x, y, z;
};

struct Tri3d {
    Vec3d v0, v1, v2;
};

static void appendBoxTriangles(std::vector<Tri3d>& tris,
                               double x0, double x1,
                               double y0, double y1,
                               double z0, double z1) {
    Vec3d p000{x0, y0, z0}, p100{x1, y0, z0}, p110{x1, y1, z0}, p010{x0, y1, z0};
    Vec3d p001{x0, y0, z1}, p101{x1, y0, z1}, p111{x1, y1, z1}, p011{x0, y1, z1};
    // Bottom (-Z)
    tris.push_back({p000, p110, p100}); tris.push_back({p000, p010, p110});
    // Top (+Z)
    tris.push_back({p001, p101, p111}); tris.push_back({p001, p111, p011});
    // Front (-Y)
    tris.push_back({p000, p100, p101}); tris.push_back({p000, p101, p001});
    // Back (+Y)
    tris.push_back({p010, p111, p110}); tris.push_back({p010, p011, p111});
    // Left (-X)
    tris.push_back({p000, p001, p011}); tris.push_back({p000, p011, p010});
    // Right (+X)
    tris.push_back({p100, p110, p111}); tris.push_back({p100, p111, p101});
}

static std::vector<Tri3d> buildCubeSTL() {
    std::vector<Tri3d> tris;
    appendBoxTriangles(tris, 0.0, 40.0, 0.0, 40.0, 0.0, 40.0);
    return tris; // 12 triangles
}

// L-shaped block: 40x40x20 mm, vertical leg at min-X, 16mm wide arm along X
static std::vector<Tri3d> buildLBlockSTL() {
    std::vector<Tri3d> tris;
    // Arm spanning X: [0, 40], Y: [0, 16], Z: [0, 20]
    appendBoxTriangles(tris, 0.0, 40.0, 0.0, 16.0, 0.0, 20.0);
    // Vertical leg spanning X: [0, 16], Y: [16, 40], Z: [0, 20]
    appendBoxTriangles(tris, 0.0, 16.0, 16.0, 40.0, 0.0, 20.0);
    return tris;
}

// 3-fin heat sink: 40x40x28 mm (base 10mm + 3 transverse dead-end fins along Y)
static std::vector<Tri3d> buildHeatSinkSTL() {
    std::vector<Tri3d> tris;
    // Base plate: X [0,40], Y [0,40], Z [0,10]
    appendBoxTriangles(tris, 0.0, 40.0, 0.0, 40.0, 0.0, 10.0);
    // 3 transverse fins (dead-end branches whose temperature lags behind the base)
    double fin_x[3][2] = {{6.0, 12.0}, {17.0, 23.0}, {28.0, 34.0}};
    for (int f = 0; f < 3; ++f) {
        appendBoxTriangles(tris, fin_x[f][0], fin_x[f][1], 0.0, 40.0, 10.0, 28.0);
    }
    return tris; // 48 triangles
}

// U-shaped heat sink with multiple internal cooling fins: 40x40x36 mm
// Bottom U-base spans [0,40]x[0,40]x[0,8]; cantilevered U side walls [0,34] in X
// funnel heat down into the cold mount while 4 internal transverse fins create multi-branch lag.
static std::vector<Tri3d> buildUHeatSinkSTL() {
    std::vector<Tri3d> tris;
    // Bottom U-base plate: X [0,40], Y [0,40], Z [0,8]
    appendBoxTriangles(tris, 0.0, 40.0, 0.0, 40.0, 0.0, 8.0);
    // Left U-wall: X [0,34], Y [0,7], Z [8,36]
    appendBoxTriangles(tris, 0.0, 34.0, 0.0, 7.0, 8.0, 36.0);
    // Right U-wall: X [0,34], Y [33,40], Z [8,36]
    appendBoxTriangles(tris, 0.0, 34.0, 33.0, 40.0, 8.0, 36.0);
    // 4 internal cooling fins spanning the U-channel (separated in X, zero shared X-faces)
    double fin_x[4][2] = {{5.0, 9.0}, {13.0, 17.0}, {21.0, 25.0}, {29.0, 33.0}};
    for (int f = 0; f < 4; ++f) {
        appendBoxTriangles(tris, fin_x[f][0], fin_x[f][1], 7.0, 33.0, 8.0, 28.0);
    }
    return tris; // 84 triangles
}

// Complex L-shaped thermal component: 40x40x34 mm stepped elbow + upper rib & cooling fins
static std::vector<Tri3d> buildComplexLBlockSTL() {
    std::vector<Tri3d> tris;
    // Main horizontal L-arm: X [0,40], Y [0,16], Z [0,14]
    appendBoxTriangles(tris, 0.0, 40.0, 0.0, 16.0, 0.0, 14.0);
    // Tall vertical L-leg: X [0,16], Y [16,40], Z [0,26]
    appendBoxTriangles(tris, 0.0, 16.0, 16.0, 40.0, 0.0, 26.0);
    // Upper thermal boss on L-leg: X [0,12], Y [20,36], Z [26,34]
    appendBoxTriangles(tris, 0.0, 12.0, 20.0, 36.0, 26.0, 34.0);
    // 3 cooling ribs/fins on horizontal L-arm (separated along X, zero shared X-faces)
    double rib_x[3][2] = {{4.0, 10.0}, {16.0, 22.0}, {28.0, 34.0}};
    double rib_z_top[3] = {30.0, 28.0, 24.0};
    for (int f = 0; f < 3; ++f) {
        appendBoxTriangles(tris, rib_x[f][0], rib_x[f][1], 0.0, 16.0, 14.0, rib_z_top[f]);
    }
    return tris; // 72 triangles
}

// UV Sphere: radius 20 mm centered at (20, 20, 20)
static std::vector<Tri3d> buildSphereSTL() {
    std::vector<Tri3d> tris;
    const int stacks = 12, slices = 16;
    const double R = 20.0, cx = 20.0, cy = 20.0, cz = 20.0;
    const double pi = 3.14159265358979323846;

    auto pt = [&](int i, int j) -> Vec3d {
        double phi = pi * i / stacks;
        double theta = 2.0 * pi * j / slices;
        return {
            cx + R * std::sin(phi) * std::cos(theta),
            cy + R * std::sin(phi) * std::sin(theta),
            cz + R * std::cos(phi)
        };
    };

    for (int i = 0; i < stacks; ++i) {
        for (int j = 0; j < slices; ++j) {
            Vec3d p00 = pt(i, j), p10 = pt(i + 1, j), p11 = pt(i + 1, j + 1), p01 = pt(i, j + 1);
            if (i != 0) tris.push_back({p00, p10, p11});
            if (i != stacks - 1) tris.push_back({p00, p11, p01});
        }
    }
    return tris; // 352 triangles
}

static std::string toAsciiSTL(const std::vector<Tri3d>& tris, const std::string& name) {
    std::ostringstream oss;
    oss << std::fixed << std::setprecision(4);
    oss << "solid " << name << "\n";
    for (const auto& t : tris) {
        Vec3d u{t.v1.x - t.v0.x, t.v1.y - t.v0.y, t.v1.z - t.v0.z};
        Vec3d v{t.v2.x - t.v0.x, t.v2.y - t.v0.y, t.v2.z - t.v0.z};
        Vec3d n{u.y * v.z - u.z * v.y, u.z * v.x - u.x * v.z, u.x * v.y - u.y * v.x};
        double len = std::sqrt(n.x * n.x + n.y * n.y + n.z * n.z);
        if (len > 1e-12) { n.x /= len; n.y /= len; n.z /= len; }
        oss << "  facet normal " << n.x << " " << n.y << " " << n.z << "\n"
            << "    outer loop\n"
            << "      vertex " << t.v0.x << " " << t.v0.y << " " << t.v0.z << "\n"
            << "      vertex " << t.v1.x << " " << t.v1.y << " " << t.v1.z << "\n"
            << "      vertex " << t.v2.x << " " << t.v2.y << " " << t.v2.z << "\n"
            << "    endloop\n"
            << "  endfacet\n";
    }
    oss << "endsolid " << name << "\n";
    return oss.str();
}

// Moller-Trumbore intersection for a ray along +X from (x_orig, y_c, z_c)
static bool rayIntersectX(const Tri3d& t, double y_c, double z_c, double& hit_x) {
    const double eps = 1e-11;
    // Ray direction = (1, 0, 0), origin = (0, y_c, z_c)
    Vec3d e1{t.v1.x - t.v0.x, t.v1.y - t.v0.y, t.v1.z - t.v0.z};
    Vec3d e2{t.v2.x - t.v0.x, t.v2.y - t.v0.y, t.v2.z - t.v0.z};
    // h = dir x e2 = (0, -e2.z, e2.y)
    Vec3d h{0.0, -e2.z, e2.y};
    double a = e1.y * h.y + e1.z * h.z;
    if (std::abs(a) < eps) return false;
    double f = 1.0 / a;
    Vec3d s{-t.v0.x, y_c - t.v0.y, z_c - t.v0.z};
    double u = f * (s.x * h.x + s.y * h.y + s.z * h.z);
    if (u < 0.0 || u > 1.0) return false;
    Vec3d q{
        s.y * e1.z - s.z * e1.y,
        s.z * e1.x - s.x * e1.z,
        s.x * e1.y - s.y * e1.x
    };
    // v = f * dot(dir, q) = f * q.x
    double v = f * q.x;
    if (v < 0.0 || u + v > 1.0) return false;
    hit_x = f * (e2.x * q.x + e2.y * q.y + e2.z * q.z);
    return true;
}

struct VoxelGrid {
    int nx, ny, nz;
    double min_x, min_y, min_z;
    double dx_m, dy_m, dz_m;
    double dx_mm, dy_mm, dz_mm;
    double k, q_dot, T_hot, T_cold;
    std::vector<int> occupied;
    std::vector<int> bc_type; // 0 = unknown, 1 = hot (min-X), 2 = cold (max-X)
    std::vector<int> dof_map;
    int unknowns = 0;
    int occupied_count = 0;

    int idx(int i, int j, int k_idx) const { return (k_idx * ny + j) * nx + i; }
};

static VoxelGrid voxelizeMesh(const std::vector<Tri3d>& tris, const Thermal3DRequest& req) {
    double min_x = 1e30, min_y = 1e30, min_z = 1e30;
    double max_x = -1e30, max_y = -1e30, max_z = -1e30;
    for (const auto& t : tris) {
        for (const auto& v : {t.v0, t.v1, t.v2}) {
            min_x = std::min(min_x, v.x); max_x = std::max(max_x, v.x);
            min_y = std::min(min_y, v.y); max_y = std::max(max_y, v.y);
            min_z = std::min(min_z, v.z); max_z = std::max(max_z, v.z);
        }
    }
    double sx = std::max(1e-3, max_x - min_x);
    double sy = std::max(1e-3, max_y - min_y);
    double sz = std::max(1e-3, max_z - min_z);
    double max_dim = std::max({sx, sy, sz});

    int res = std::max(4, std::min(16, req.resolution));
    double cell_mm = max_dim / res;

    VoxelGrid g;
    g.nx = std::max(3, static_cast<int>(std::round(sx / cell_mm)));
    g.ny = std::max(2, static_cast<int>(std::round(sy / cell_mm)));
    g.nz = std::max(2, static_cast<int>(std::round(sz / cell_mm)));
    g.min_x = min_x; g.min_y = min_y; g.min_z = min_z;
    g.dx_mm = sx / g.nx; g.dy_mm = sy / g.ny; g.dz_mm = sz / g.nz;
    g.dx_m = g.dx_mm * 0.001; g.dy_m = g.dy_mm * 0.001; g.dz_m = g.dz_mm * 0.001;
    g.k = req.k; g.q_dot = req.q_dot; g.T_hot = req.T_hot; g.T_cold = req.T_cold;

    int total = g.nx * g.ny * g.nz;
    g.occupied.assign(total, 0);
    g.bc_type.assign(total, 0);
    g.dof_map.assign(total, -1);

    // X-axis ray-cast occupancy with slight irrational jitter to avoid triangle edge degeneracies
    for (int k_idx = 0; k_idx < g.nz; ++k_idx) {
        double z_c = min_z + (k_idx + 0.500317) * g.dz_mm;
        for (int j = 0; j < g.ny; ++j) {
            double y_c = min_y + (j + 0.500193) * g.dy_mm;
            std::vector<double> hits;
            for (const auto& t : tris) {
                double hx = 0.0;
                if (rayIntersectX(t, y_c, z_c, hx)) hits.push_back(hx);
            }
            std::sort(hits.begin(), hits.end());
            // Deduplicate near-identical hits from shared edges
            std::vector<double> clean_hits;
            for (double h : hits) {
                if (clean_hits.empty() || std::abs(h - clean_hits.back()) > 1e-6) {
                    clean_hits.push_back(h);
                }
            }
            for (int i = 0; i < g.nx; ++i) {
                double x_c = min_x + (i + 0.5) * g.dx_mm;
                int count_left = 0;
                for (double h : clean_hits) {
                    if (h < x_c) count_left++;
                    else break;
                }
                if (count_left % 2 == 1) {
                    int id = g.idx(i, j, k_idx);
                    g.occupied[id] = 1;
                    g.occupied_count++;
                }
            }
        }
    }

    // Assign hot boundary (min-X occupied) and cold boundary (max-X occupied)
    // Using the global min-X layer (i == 0) and max-X layer (i == nx - 1)
    for (int k_idx = 0; k_idx < g.nz; ++k_idx) {
        for (int j = 0; j < g.ny; ++j) {
            for (int i = 0; i < g.nx; ++i) {
                int id = g.idx(i, j, k_idx);
                if (!g.occupied[id]) continue;
                if (i == 0) g.bc_type[id] = 1;
                else if (i == g.nx - 1) g.bc_type[id] = 2;
                else g.dof_map[id] = g.unknowns++;
            }
        }
    }
    return g;
}

struct SparseRow {
    int nbr[6] = {-1, -1, -1, -1, -1, -1};
    double coeff[6] = {0, 0, 0, 0, 0, 0};
    double diag = 0.0;
    double rhs = 0.0;
    double x_norm = 0.5;
};

struct LinearSystem {
    int N = 0;
    std::vector<SparseRow> rows;
    std::vector<double> b;
    std::vector<double> x0; // Linear 1D starting guess
    int non_zeros = 0;
};

static LinearSystem assembleFVM(const VoxelGrid& g) {
    LinearSystem sys;
    sys.N = g.unknowns;
    sys.rows.resize(sys.N);
    sys.b.assign(sys.N, 0.0);
    sys.x0.assign(sys.N, 0.0);

    double Ax = g.dy_m * g.dz_m;
    double Ay = g.dx_m * g.dz_m;
    double Az = g.dx_m * g.dy_m;
    double Vp = g.dx_m * g.dy_m * g.dz_m;

    double Gx = g.k * Ax / g.dx_m;
    double Gy = g.k * Ay / g.dy_m;
    double Gz = g.k * Az / g.dz_m;

    const int di[6] = {-1, 1, 0, 0, 0, 0};
    const int dj[6] = {0, 0, -1, 1, 0, 0};
    const int dk[6] = {0, 0, 0, 0, -1, 1};
    const double Gf[6] = {Gx, Gx, Gy, Gy, Gz, Gz};

    for (int k_idx = 0; k_idx < g.nz; ++k_idx) {
        for (int j = 0; j < g.ny; ++j) {
            for (int i = 0; i < g.nx; ++i) {
                int id = g.idx(i, j, k_idx);
                int r = g.dof_map[id];
                if (r < 0) continue;

                SparseRow& row = sys.rows[r];
                row.diag = 0.0;
                row.rhs = g.q_dot * Vp;
                double x_frac = (g.nx > 1) ? static_cast<double>(i) / (g.nx - 1) : 0.5;
                row.x_norm = x_frac;
                sys.x0[r] = g.T_hot + (g.T_cold - g.T_hot) * x_frac;

                for (int d = 0; d < 6; ++d) {
                    int ni = i + di[d], nj = j + dj[d], nk = k_idx + dk[d];
                    if (ni < 0 || ni >= g.nx || nj < 0 || nj >= g.ny || nk < 0 || nk >= g.nz) continue;
                    int nid = g.idx(ni, nj, nk);
                    if (!g.occupied[nid]) continue; // Insulated surface

                    row.diag += Gf[d];
                    if (g.bc_type[nid] == 1) {
                        row.rhs += Gf[d] * g.T_hot;
                    } else if (g.bc_type[nid] == 2) {
                        row.rhs += Gf[d] * g.T_cold;
                    } else {
                        row.nbr[d] = g.dof_map[nid];
                        row.coeff[d] = -Gf[d];
                        sys.non_zeros++;
                    }
                }
                sys.non_zeros++; // diagonal
                sys.b[r] = row.rhs;
            }
        }
    }
    return sys;
}

static void matVec(const LinearSystem& sys, const std::vector<double>& v, std::vector<double>& out) {
    for (int r = 0; r < sys.N; ++r) {
        const auto& row = sys.rows[r];
        double s = row.diag * v[r];
        for (int d = 0; d < 6; ++d) {
            if (row.nbr[d] >= 0) s += row.coeff[d] * v[row.nbr[d]];
        }
        out[r] = s;
    }
}

static double vecNorm2(const std::vector<double>& v) {
    double s = 0.0;
    for (double x : v) s += x * x;
    return std::sqrt(s);
}

static double dotProd(const std::vector<double>& a, const std::vector<double>& b) {
    double s = 0.0;
    for (size_t i = 0; i < a.size(); ++i) s += a[i] * b[i];
    return s;
}

static size_t sparseSystemBytes(const LinearSystem& sys) {
    return sys.rows.capacity() * sizeof(SparseRow)
         + sys.b.capacity() * sizeof(double)
         + sys.x0.capacity() * sizeof(double);
}

// Solver 1: Direct Dense Gaussian Elimination with Partial Pivoting
static Solver3DMetrics solveDirect(const LinearSystem& sys, std::vector<double>& T_out) {
    Solver3DMetrics m;
    m.solver_name = "Direct";
    m.method = "Dense Gaussian elimination with partial pivoting";
    int N = sys.N;
    m.efficiency_note = "Reference accuracy, O(N^3) time, O(N^2) memory";

    if (N > 1200 || N == 0) {
        m.skipped = true;
        size_t projected_bytes = sparseSystemBytes(sys)
            + (static_cast<size_t>(N) * N + 2ULL * N) * sizeof(double);
        m.memory_kb = static_cast<double>(projected_bytes) / 1024.0;
        T_out.clear();
        return m;
    }

    auto t0 = std::chrono::high_resolution_clock::now();
    std::vector<double> A(static_cast<size_t>(N) * N, 0.0);
    std::vector<double> rhs = sys.b;
    for (int r = 0; r < N; ++r) {
        A[static_cast<size_t>(r) * N + r] = sys.rows[r].diag;
        for (int d = 0; d < 6; ++d) {
            int c = sys.rows[r].nbr[d];
            if (c >= 0) A[static_cast<size_t>(r) * N + c] = sys.rows[r].coeff[d];
        }
    }

    for (int k = 0; k < N; ++k) {
        int piv = k;
        double maxv = std::abs(A[static_cast<size_t>(k) * N + k]);
        for (int i = k + 1; i < N; ++i) {
            double v = std::abs(A[static_cast<size_t>(i) * N + k]);
            if (v > maxv) { maxv = v; piv = i; }
        }
        if (piv != k) {
            for (int j = k; j < N; ++j) std::swap(A[static_cast<size_t>(k) * N + j], A[static_cast<size_t>(piv) * N + j]);
            std::swap(rhs[k], rhs[piv]);
        }
        double diag = A[static_cast<size_t>(k) * N + k];
        if (std::abs(diag) < 1e-18) continue;
        for (int i = k + 1; i < N; ++i) {
            double f = A[static_cast<size_t>(i) * N + k] / diag;
            if (f == 0.0) continue;
            for (int j = k; j < N; ++j) A[static_cast<size_t>(i) * N + j] -= f * A[static_cast<size_t>(k) * N + j];
            rhs[i] -= f * rhs[k];
        }
    }

    T_out.assign(N, 0.0);
    for (int i = N - 1; i >= 0; --i) {
        double s = rhs[i];
        for (int j = i + 1; j < N; ++j) s -= A[static_cast<size_t>(i) * N + j] * T_out[j];
        T_out[i] = s / A[static_cast<size_t>(i) * N + i];
    }
    auto t1 = std::chrono::high_resolution_clock::now();

    std::vector<double> Ax(N), rvec(N);
    matVec(sys, T_out, Ax);
    for (int i = 0; i < N; ++i) rvec[i] = sys.b[i] - Ax[i];
    double bnorm = std::max(1e-30, vecNorm2(sys.b));

    size_t alloc_bytes = sparseSystemBytes(sys)
        + (A.capacity() + rhs.capacity() + T_out.capacity()) * sizeof(double);
    m.memory_kb = static_cast<double>(alloc_bytes) / 1024.0;
    m.time_ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
    m.iterations = 0;
    m.final_residual = vecNorm2(rvec) / bnorm;
    m.converged = true;
    m.residual_history.push_back(m.final_residual);
    return m;
}

// Solver 2: Matrix-Free Conjugate Gradient (4 work vectors: x, r, p, Ap)
static Solver3DMetrics solveCG(const LinearSystem& sys, double tol, std::vector<double>& T_out) {
    Solver3DMetrics m;
    m.solver_name = "Conjugate Gradient";
    m.method = "Iterative SPD Krylov method (matrix-free)";
    int N = sys.N;
    m.efficiency_note = "Optimal (fastest + lowest O(N) memory)";

    if (N == 0) { m.converged = true; return m; }

    T_out = sys.x0;
    std::vector<double> r(N), p(N), Ap(N);
    double bnorm = std::max(1e-30, vecNorm2(sys.b));

    auto t0 = std::chrono::high_resolution_clock::now();
    matVec(sys, T_out, Ap);
    for (int i = 0; i < N; ++i) {
        r[i] = sys.b[i] - Ap[i];
        p[i] = r[i];
    }
    double rr_old = dotProd(r, r);
    double rel_res = std::sqrt(rr_old) / bnorm;
    m.residual_history.push_back(rel_res);

    int max_iter = std::max(500, 4 * N);
    int iter = 0;
    while (rel_res > tol && iter < max_iter) {
        iter++;
        matVec(sys, p, Ap);
        double pAp = dotProd(p, Ap);
        if (pAp <= 0.0) break; // Not SPD guard
        double alpha = rr_old / pAp;
        for (int i = 0; i < N; ++i) {
            T_out[i] += alpha * p[i];
            r[i] -= alpha * Ap[i];
        }
        double rr_new = dotProd(r, r);
        rel_res = std::sqrt(rr_new) / bnorm;
        m.residual_history.push_back(rel_res);
        if (rel_res <= tol) break;

        double beta = rr_new / rr_old;
        for (int i = 0; i < N; ++i) p[i] = r[i] + beta * p[i];
        rr_old = rr_new;
    }
    auto t1 = std::chrono::high_resolution_clock::now();

    // Exact post-solve residual ||b - A*T_out|| / ||b||
    matVec(sys, T_out, Ap);
    for (int i = 0; i < N; ++i) r[i] = sys.b[i] - Ap[i];
    double true_res = vecNorm2(r) / bnorm;

    size_t alloc_bytes = sparseSystemBytes(sys)
        + (T_out.capacity() + r.capacity() + p.capacity() + Ap.capacity()) * sizeof(double);
    m.memory_kb = static_cast<double>(alloc_bytes) / 1024.0;
    m.time_ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
    m.iterations = iter;
    m.final_residual = true_res;
    m.converged = (true_res <= tol * 10.0 && rel_res <= tol);
    return m;
}

// Solver 3: Restarted GMRES(30) with Double Modified Gram-Schmidt & Givens Rotations
static Solver3DMetrics solveGMRES(const LinearSystem& sys, double tol, std::vector<double>& T_out) {
    const int restart_m = 30;
    Solver3DMetrics m;
    m.solver_name = "GMRES(30)";
    m.method = "Iterative restarted Arnoldi Krylov";
    int N = sys.N;
    m.efficiency_note = "Balanced general Krylov solver (nonsymmetric-ready)";

    if (N == 0) { m.converged = true; return m; }

    T_out = sys.x0;
    std::vector<double> r(N), w(N);
    double bnorm = std::max(1e-30, vecNorm2(sys.b));

    auto t0 = std::chrono::high_resolution_clock::now();
    int total_iters = 0;
    int max_total_iters = std::max(600, 5 * N);
    double rel_res = 1.0;

    std::vector<std::vector<double>> V(restart_m + 1, std::vector<double>(N, 0.0));
    std::vector<std::vector<double>> H(restart_m + 1, std::vector<double>(restart_m, 0.0));
    std::vector<double> cs(restart_m, 0.0), sn(restart_m, 0.0), g(restart_m + 1, 0.0);

    while (total_iters < max_total_iters) {
        matVec(sys, T_out, w);
        for (int i = 0; i < N; ++i) r[i] = sys.b[i] - w[i];
        double beta = vecNorm2(r);
        rel_res = beta / bnorm;
        if (total_iters == 0) m.residual_history.push_back(rel_res);
        if (rel_res <= tol) break;

        for (int i = 0; i < N; ++i) V[0][i] = r[i] / beta;
        std::fill(g.begin(), g.end(), 0.0);
        g[0] = beta;

        int k_done = 0;
        for (int j = 0; j < restart_m && total_iters < max_total_iters; ++j) {
            total_iters++;
            k_done = j + 1;
            matVec(sys, V[j], w);

            // Double Modified Gram-Schmidt for stability
            for (int i = 0; i <= j; ++i) H[i][j] = 0.0;
            for (int pass = 0; pass < 2; ++pass) {
                for (int i = 0; i <= j; ++i) {
                    double h_ij = dotProd(w, V[i]);
                    H[i][j] += h_ij;
                    for (int row = 0; row < N; ++row) w[row] -= h_ij * V[i][row];
                }
            }
            H[j + 1][j] = vecNorm2(w);
            if (H[j + 1][j] > 1e-18) {
                for (int row = 0; row < N; ++row) V[j + 1][row] = w[row] / H[j + 1][j];
            } else {
                std::fill(V[j + 1].begin(), V[j + 1].end(), 0.0);
            }

            // Apply previous Givens rotations to column j of H
            for (int i = 0; i < j; ++i) {
                double temp = cs[i] * H[i][j] + sn[i] * H[i + 1][j];
                H[i + 1][j] = -sn[i] * H[i][j] + cs[i] * H[i + 1][j];
                H[i][j] = temp;
            }
            // Compute new Givens rotation
            double denom = std::hypot(H[j][j], H[j + 1][j]);
            if (denom < 1e-30) denom = 1e-30;
            cs[j] = H[j][j] / denom;
            sn[j] = H[j + 1][j] / denom;
            H[j][j] = cs[j] * H[j][j] + sn[j] * H[j + 1][j];
            H[j + 1][j] = 0.0;

            double g_j = g[j];
            g[j] = cs[j] * g_j;
            g[j + 1] = -sn[j] * g_j;

            rel_res = std::abs(g[j + 1]) / bnorm;
            m.residual_history.push_back(rel_res);
            if (rel_res <= tol) break;
        }

        // Back-substitution for y in upper-triangular H[0..k_done-1][0..k_done-1]
        std::vector<double> y(k_done, 0.0);
        for (int i = k_done - 1; i >= 0; --i) {
            double s = g[i];
            for (int col = i + 1; col < k_done; ++col) s -= H[i][col] * y[col];
            y[i] = s / (std::abs(H[i][i]) > 1e-30 ? H[i][i] : 1e-30);
        }
        for (int j = 0; j < k_done; ++j) {
            for (int row = 0; row < N; ++row) T_out[row] += y[j] * V[j][row];
        }
        if (rel_res <= tol) break;
    }
    auto t1 = std::chrono::high_resolution_clock::now();

    // Exact post-solve residual ||b - A*T_out|| / ||b||
    matVec(sys, T_out, w);
    for (int i = 0; i < N; ++i) r[i] = sys.b[i] - w[i];
    double true_res = vecNorm2(r) / bnorm;

    size_t alloc_bytes = sparseSystemBytes(sys)
        + (T_out.capacity() + r.capacity() + w.capacity()
           + cs.capacity() + sn.capacity() + g.capacity() + static_cast<size_t>(restart_m)) * sizeof(double);
    for (const auto& vrow : V) alloc_bytes += vrow.capacity() * sizeof(double);
    for (const auto& hrow : H) alloc_bytes += hrow.capacity() * sizeof(double);
    m.memory_kb = static_cast<double>(alloc_bytes) / 1024.0;
    m.time_ms = std::chrono::duration<double, std::milli>(t1 - t0).count();
    m.iterations = total_iters;
    m.final_residual = true_res;
    m.converged = (true_res <= tol * 10.0 && rel_res <= tol);
    return m;
}

} // namespace

Solver3DComparisonResult Thermal3DSolverSuite::runAnalysis(const Thermal3DRequest& req) {
    std::vector<Tri3d> tris;
    std::string label;
    std::string gtype = req.geometry;

    if (gtype == "custom" && !req.stl_content.empty()) {
        label = "Custom Uploaded STL";
        auto mesh = GeometryParser::parseSTL(req.stl_content);
        for (size_t idx = 0; idx + 8 < mesh.positions.size(); idx += 9) {
            tris.push_back({
                {mesh.positions[idx + 0], mesh.positions[idx + 1], mesh.positions[idx + 2]},
                {mesh.positions[idx + 3], mesh.positions[idx + 4], mesh.positions[idx + 5]},
                {mesh.positions[idx + 6], mesh.positions[idx + 7], mesh.positions[idx + 8]}
            });
        }
    } else if (gtype == "cube") {
        label = "Cube (baseline)";
        tris = buildCubeSTL();
    } else if (gtype == "u_heatsink") {
        label = "U-shaped heat sink (multi-fin)";
        tris = buildUHeatSinkSTL();
    } else if (gtype == "complex_l") {
        label = "Complex L-shaped thermal component";
        tris = buildComplexLBlockSTL();
    } else if (gtype == "heatsink") {
        label = "3-fin heat sink";
        tris = buildHeatSinkSTL();
    } else if (gtype == "sphere") {
        label = "Sphere";
        tris = buildSphereSTL();
    } else {
        gtype = "lblock";
        label = "L-shaped block";
        tris = buildLBlockSTL();
    }

    if (tris.empty()) {
        gtype = "lblock";
        label = "L-shaped block";
        tris = buildLBlockSTL();
    }

    VoxelGrid g = voxelizeMesh(tris, req);
    LinearSystem sys = assembleFVM(g);

    std::vector<double> T_direct, T_cg, T_gmres;
    Solver3DMetrics m_direct = solveDirect(sys, T_direct);
    Solver3DMetrics m_cg = solveCG(sys, req.tol, T_cg);
    Solver3DMetrics m_gmres = solveGMRES(sys, req.tol, T_gmres);

    const std::vector<double>& T_ref = !T_direct.empty() ? T_direct : T_cg;

    if (!T_direct.empty()) {
        double max_cg = 0.0, max_gm = 0.0;
        for (int i = 0; i < sys.N; ++i) {
            max_cg = std::max(max_cg, std::abs(T_cg[i] - T_direct[i]));
            max_gm = std::max(max_gm, std::abs(T_gmres[i] - T_direct[i]));
        }
        m_cg.max_delta_T_vs_direct = max_cg;
        m_gmres.max_delta_T_vs_direct = max_gm;
    }

    Solver3DComparisonResult res;
    res.geometry_type = gtype;
    res.geometry_label = label;
    res.triangle_count = static_cast<int>(tris.size());
    res.size_x_mm = g.nx * g.dx_mm;
    res.size_y_mm = g.ny * g.dy_mm;
    res.size_z_mm = g.nz * g.dz_mm;
    res.nx = g.nx; res.ny = g.ny; res.nz = g.nz;
    res.occupied_voxels = g.occupied_count;
    res.unknowns = g.unknowns;
    res.solvers = {m_direct, m_cg, m_gmres};
    res.generated_stl = (gtype == "custom") ? req.stl_content : toAsciiSTL(tris, gtype);

    auto getT = [&](const std::vector<double>& vec, int id) -> double {
        if (!g.occupied[id]) return NAN;
        if (g.bc_type[id] == 1) return g.T_hot;
        if (g.bc_type[id] == 2) return g.T_cold;
        return vec[g.dof_map[id]];
    };

    // Physics stats, linearity departure, voxels & mid-Y slice
    double sum_T = 0.0;
    double min_T = 1e30, max_T = -1e30, max_lin_dep = 0.0;
    int count_T = 0;

    int j_mid = g.ny / 2;
    res.mid_y_slice.assign(g.nz, std::vector<double>(g.nx, -1.0));

    for (int k_idx = 0; k_idx < g.nz; ++k_idx) {
        for (int j = 0; j < g.ny; ++j) {
            for (int i = 0; i < g.nx; ++i) {
                int id = g.idx(i, j, k_idx);
                if (!g.occupied[id]) continue;
                double td = !T_direct.empty() ? getT(T_direct, id) : getT(T_cg, id);
                double tc = getT(T_cg, id);
                double tg = getT(T_gmres, id);

                min_T = std::min(min_T, td);
                max_T = std::max(max_T, td);
                sum_T += td;
                count_T++;

                double x_frac = (g.nx > 1) ? static_cast<double>(i) / (g.nx - 1) : 0.5;
                double T_lin = g.T_hot + (g.T_cold - g.T_hot) * x_frac;
                max_lin_dep = std::max(max_lin_dep, std::abs(td - T_lin));

                if (j == j_mid) res.mid_y_slice[k_idx][i] = td;

                res.voxels.push_back({
                    g.min_x + (i + 0.5) * g.dx_mm,
                    g.min_y + (j + 0.5) * g.dy_mm,
                    g.min_z + (k_idx + 0.5) * g.dz_mm,
                    td, tc, tg
                });
            }
        }
    }

    res.min_T = (count_T > 0) ? min_T : g.T_cold;
    res.max_T = (count_T > 0) ? max_T : g.T_hot;
    res.mean_T = (count_T > 0) ? sum_T / count_T : 0.5 * (g.T_hot + g.T_cold);
    res.max_linearity_departure_C = max_lin_dep;

    // Energy balance: Heat in at hot boundary, Heat out at cold boundary, Generated q_dot * V
    double Ax = g.dy_m * g.dz_m;
    double Gx = g.k * Ax / g.dx_m;
    double Vp = g.dx_m * g.dy_m * g.dz_m;
    double Q_in = 0.0, Q_out = 0.0, Q_gen = 0.0;

    for (int k_idx = 0; k_idx < g.nz; ++k_idx) {
        for (int j = 0; j < g.ny; ++j) {
            for (int i = 0; i < g.nx; ++i) {
                int id = g.idx(i, j, k_idx);
                if (!g.occupied[id]) continue;
                if (g.bc_type[id] == 0) {
                    Q_gen += g.q_dot * Vp;
                }
                if (g.bc_type[id] == 1 && i + 1 < g.nx) {
                    int nid = g.idx(i + 1, j, k_idx);
                    if (g.occupied[nid]) Q_in += Gx * (g.T_hot - getT(T_ref, nid));
                }
                if (g.bc_type[id] == 2 && i - 1 >= 0) {
                    int nid = g.idx(i - 1, j, k_idx);
                    if (g.occupied[nid]) Q_out += Gx * (getT(T_ref, nid) - g.T_cold);
                }
            }
        }
    }
    res.heat_in_W = Q_in;
    res.heat_out_W = Q_out;
    res.heat_generated_W = Q_gen;
    res.energy_balance_error = (std::abs(Q_out) > 1e-12) ? std::abs(Q_out - (Q_in + Q_gen)) / std::abs(Q_out) : 0.0;

    // X-slice average temperature & axial heat flux q_x = -k dT/dx
    for (int i = 0; i < g.nx; ++i) {
        double sum_x = 0.0;
        int cnt_x = 0;
        for (int k_idx = 0; k_idx < g.nz; ++k_idx) {
            for (int j = 0; j < g.ny; ++j) {
                int id = g.idx(i, j, k_idx);
                if (g.occupied[id]) {
                    sum_x += getT(T_ref, id);
                    cnt_x++;
                }
            }
        }
        double avgT = (cnt_x > 0) ? sum_x / cnt_x : 0.0;
        double x_m = (g.min_x + (i + 0.5) * g.dx_mm) * 0.001 - (g.min_x + 0.5 * g.nx * g.dx_mm) * 0.001;
        res.x_slices.push_back({x_m, avgT, 0.0});
    }
    for (int i = 0; i < g.nx; ++i) {
        double dTdx = 0.0;
        if (g.nx >= 2) {
            if (i == 0) dTdx = (res.x_slices[1].avg_T_C - res.x_slices[0].avg_T_C) / g.dx_m;
            else if (i == g.nx - 1) dTdx = (res.x_slices[i].avg_T_C - res.x_slices[i - 1].avg_T_C) / g.dx_m;
            else dTdx = (res.x_slices[i + 1].avg_T_C - res.x_slices[i - 1].avg_T_C) / (2.0 * g.dx_m);
        }
        res.x_slices[i].qx_W_m2 = -g.k * dTdx;
    }

    return res;
}

Solver3DComparisonResult Thermal3DSolverSuite::compareSolvers(const std::string& geometry, int grid_n) {
    Thermal3DRequest req;
    req.geometry = geometry;
    req.resolution = grid_n;
    return runAnalysis(req);
}

} // namespace workbench
