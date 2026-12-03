#pragma once
#include <vector>
#include <string>
#include "json.hpp"

namespace workbench {

struct Solver3DMetrics {
    std::string solver_name;
    double time_ms = 0.0;
    int iterations = 0;
    double final_residual = 0.0;
    double memory_mb = 0.0;
    bool skipped = false;
    std::vector<double> residual_history;

    nlohmann::json toJson() const;
};

struct Solver3DComparisonResult {
    std::string geometry_type; // "cube" or "heatsink"
    int grid_n = 16;
    int active_dofs = 0;
    std::vector<Solver3DMetrics> solvers;
    std::vector<std::vector<double>> mid_y_slice; // 2D slice for visualization

    nlohmann::json toJson() const;
};

class Thermal3DSolverSuite {
public:
    static Solver3DComparisonResult compareSolvers(const std::string& geometry = "heatsink", int grid_n = 16);
};

} // namespace workbench
