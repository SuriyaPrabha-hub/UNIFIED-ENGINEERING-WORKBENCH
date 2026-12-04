#pragma once
#include <vector>
#include <string>
#include "json.hpp"

namespace workbench {

struct Thermal3DRequest {
    std::string geometry = "u_heatsink"; // "cube", "u_heatsink", "complex_l", "lblock", "heatsink", "sphere", or "custom"
    std::string stl_content;         // optional ASCII or Binary STL payload when geometry == "custom"
    double k = 205.0;                // W/(m*K) Aluminium 6061
    double q_dot = 10000.0;          // W/m^3 uniform heat generation
    double T_hot = 100.0;            // degC at minimum-X
    double T_cold = 20.0;            // degC at maximum-X
    int resolution = 10;             // cells along longest axis (4..14)
    double tol = 1e-8;               // relative residual tolerance
};

struct Solver3DMetrics {
    std::string solver_name; // "Direct", "Conjugate Gradient", "GMRES(30)"
    std::string method;
    double time_ms = 0.0;
    double memory_kb = 0.0;
    int iterations = 0;
    double final_residual = 0.0;
    double max_delta_T_vs_direct = 0.0;
    bool converged = false;
    bool skipped = false;
    std::string efficiency_note;
    std::vector<double> residual_history;

    nlohmann::json toJson() const;
    std::string toCsv() const;
};

struct XSliceProfile {
    double x_m = 0.0;
    double avg_T_C = 0.0;
    double qx_W_m2 = 0.0;
};

struct VoxelPoint {
    double x_mm = 0.0;
    double y_mm = 0.0;
    double z_mm = 0.0;
    double T_direct = 0.0;
    double T_cg = 0.0;
    double T_gmres = 0.0;
};

struct Solver3DComparisonResult {
    std::string geometry_type;
    std::string geometry_label;
    int triangle_count = 0;
    double size_x_mm = 40.0;
    double size_y_mm = 40.0;
    double size_z_mm = 40.0;
    int nx = 10, ny = 10, nz = 10;
    int occupied_voxels = 0;
    int unknowns = 0;

    // Physics & verification metrics
    double min_T = 20.0;
    double max_T = 100.0;
    double mean_T = 60.0;
    double max_linearity_departure_C = 0.0;
    double heat_in_W = 0.0;
    double heat_out_W = 0.0;
    double heat_generated_W = 0.0;
    double energy_balance_error = 0.0;

    std::vector<Solver3DMetrics> solvers;
    std::vector<XSliceProfile> x_slices;
    std::vector<VoxelPoint> voxels;
    std::vector<std::vector<double>> mid_y_slice;
    std::string generated_stl; // ASCII STL of the geometry for 3D viewer

    nlohmann::json toJson() const;
    std::string toCsv() const;
};

class Thermal3DSolverSuite {
public:
    static Solver3DComparisonResult runAnalysis(const Thermal3DRequest& req);
    // Backward-compatible overload for simple callers/tests
    static Solver3DComparisonResult compareSolvers(const std::string& geometry = "lblock", int grid_n = 10);
};

} // namespace workbench
