#include "thermal_3d_solvers.hpp"
#include <algorithm>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <string>
#include <vector>

using namespace workbench;
namespace fs = std::filesystem;

static double medianOf(std::vector<double> vals) {
    if (vals.empty()) return 0.0;
    std::sort(vals.begin(), vals.end());
    return vals[vals.size() / 2];
}

int main(int argc, char** argv) {
    std::string out_dir = (argc >= 2) ? argv[1] : "results";
    fs::create_directories(out_dir);

    const std::vector<std::string> geometries = {
        "cube", "lblock", "complex_l", "heatsink", "u_heatsink", "sphere"
    };

    std::ofstream cmp_csv(out_dir + "/thermal_3d_solver_comparison.csv");
    cmp_csv << "Geometry,Label,Triangles,Grid,Occupied_Voxels,Unknowns,"
            << "Min_T_C,Max_T_C,Mean_T_C,Max_Linearity_Departure_C,"
            << "Heat_In_W,Heat_Out_W,Heat_Gen_W,Energy_Balance_Error,"
            << "Solver,Method,Median_Time_ms,Memory_KB,Iterations,Final_Residual,Max_Delta_T_vs_Direct_C,Converged,Skipped\n";

    std::ofstream slice_csv(out_dir + "/thermal_3d_x_slice_profiles.csv");
    slice_csv << "Geometry,Label,X_m,Slice_Avg_Temp_C,Axial_Heat_Flux_qx_W_m2\n";

    nlohmann::json full_json = nlohmann::json::object();
    full_json["parameters"] = {
        {"material", "Aluminium 6061"},
        {"k_W_mK", 205.0},
        {"q_dot_W_m3", 10000.0},
        {"T_hot_C", 100.0},
        {"T_cold_C", 20.0},
        {"resolution", 10},
        {"tol", 1e-8},
        {"timing_trials_per_geometry", 15}
    };
    full_json["simulations"] = nlohmann::json::array();

    for (const auto& geom : geometries) {
        Thermal3DRequest req;
        req.geometry = geom;
        req.resolution = 10;
        req.tol = 1e-8;

        const int TRIALS = 15;
        std::vector<double> times[3];
        Solver3DComparisonResult rep;
        for (int t = 0; t < TRIALS; ++t) {
            rep = Thermal3DSolverSuite::runAnalysis(req);
            for (size_t s = 0; s < 3 && s < rep.solvers.size(); ++s) {
                times[s].push_back(rep.solvers[s].time_ms);
            }
        }

        // Record genuine median runtime across trials
        for (size_t s = 0; s < 3 && s < rep.solvers.size(); ++s) {
            rep.solvers[s].time_ms = medianOf(times[s]);
            const auto& sm = rep.solvers[s];
            cmp_csv << rep.geometry_type << ",\"" << rep.geometry_label << "\","
                    << rep.triangle_count << "," << rep.nx << "x" << rep.ny << "x" << rep.nz << ","
                    << rep.occupied_voxels << "," << rep.unknowns << ","
                    << std::fixed << std::setprecision(4)
                    << rep.min_T << "," << rep.max_T << "," << rep.mean_T << "," << rep.max_linearity_departure_C << ","
                    << rep.heat_in_W << "," << rep.heat_out_W << "," << rep.heat_generated_W << ","
                    << std::scientific << std::setprecision(6) << rep.energy_balance_error << ","
                    << sm.solver_name << ",\"" << sm.method << "\","
                    << std::fixed << std::setprecision(4) << sm.time_ms << ","
                    << std::setprecision(3) << sm.memory_kb << "," << sm.iterations << ","
                    << std::scientific << std::setprecision(6) << sm.final_residual << ","
                    << sm.max_delta_T_vs_direct << ","
                    << (sm.converged ? "true" : "false") << ","
                    << (sm.skipped ? "true" : "false") << "\n";
        }

        for (const auto& sl : rep.x_slices) {
            slice_csv << rep.geometry_type << ",\"" << rep.geometry_label << "\","
                      << std::fixed << std::setprecision(6)
                      << sl.x_m << "," << sl.avg_T_C << "," << sl.qx_W_m2 << "\n";
        }

        nlohmann::json item = rep.toJson();
        item.erase("generated_stl"); // keep JSON compact for inspection
        full_json["simulations"].push_back(item);
        std::cout << "[EXPORTED] " << rep.geometry_label << " (unknowns=" << rep.unknowns
                  << ", CG=" << rep.solvers[1].time_ms << " ms, " << rep.solvers[1].memory_kb << " KB)\n";
    }

    // Scaling study on complex_l and u_heatsink across resolutions 8, 10, 12, 14, 16
    std::ofstream scale_csv(out_dir + "/thermal_3d_scaling_study.csv");
    scale_csv << "Geometry,Resolution,Grid,Unknowns,"
              << "Direct_ms,Direct_KB,Direct_Skipped,"
              << "CG_ms,CG_KB,CG_Iters,CG_Residual,"
              << "GMRES_ms,GMRES_KB,GMRES_Iters,GMRES_Residual\n";

    nlohmann::json scaling_json = nlohmann::json::array();
    for (const std::string& sgeom : {"complex_l", "u_heatsink"}) {
        for (int res : {8, 10, 12, 14, 16}) {
            Thermal3DRequest req;
            req.geometry = sgeom;
            req.resolution = res;
            req.tol = 1e-8;
            int trials = (res <= 12) ? 9 : 3;
            std::vector<double> dt, ct, gt;
            Solver3DComparisonResult r;
            for (int t = 0; t < trials; ++t) {
                r = Thermal3DSolverSuite::runAnalysis(req);
                dt.push_back(r.solvers[0].time_ms);
                ct.push_back(r.solvers[1].time_ms);
                gt.push_back(r.solvers[2].time_ms);
            }
            double d_ms = medianOf(dt), c_ms = medianOf(ct), g_ms = medianOf(gt);
            scale_csv << sgeom << "," << res << "," << r.nx << "x" << r.ny << "x" << r.nz << "," << r.unknowns << ","
                      << std::fixed << std::setprecision(4) << d_ms << ","
                      << std::setprecision(3) << r.solvers[0].memory_kb << "," << (r.solvers[0].skipped ? "true" : "false") << ","
                      << std::setprecision(4) << c_ms << "," << std::setprecision(3) << r.solvers[1].memory_kb << ","
                      << r.solvers[1].iterations << "," << std::scientific << std::setprecision(6) << r.solvers[1].final_residual << ","
                      << std::fixed << std::setprecision(4) << g_ms << "," << std::setprecision(3) << r.solvers[2].memory_kb << ","
                      << r.solvers[2].iterations << "," << std::scientific << std::setprecision(6) << r.solvers[2].final_residual << "\n";

            scaling_json.push_back({
                {"geometry", sgeom},
                {"resolution", res},
                {"unknowns", r.unknowns},
                {"direct_ms", d_ms}, {"direct_kb", r.solvers[0].memory_kb}, {"direct_skipped", r.solvers[0].skipped},
                {"cg_ms", c_ms}, {"cg_kb", r.solvers[1].memory_kb}, {"cg_iters", r.solvers[1].iterations},
                {"gmres_ms", g_ms}, {"gmres_kb", r.solvers[2].memory_kb}, {"gmres_iters", r.solvers[2].iterations}
            });
        }
    }
    full_json["scaling_study"] = scaling_json;

    std::ofstream cmp_json(out_dir + "/thermal_3d_solver_comparison.json");
    cmp_json << full_json.dump(2) << "\n";

    std::cout << "Generated genuine C++ 3D CSV/JSON results in " << out_dir << "/\n";
    return 0;
}
