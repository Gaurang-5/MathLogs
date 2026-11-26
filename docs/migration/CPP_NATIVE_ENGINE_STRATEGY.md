# C++ native engine strategy

Keep routine database access, permissions, billing, payments and business rules in Python. Evaluate C++20 for pure image/document preprocessing, eligible retrieval kernels, model inference, numerical optimization and high-volume intelligence workloads. The earlier fee-pilot benchmark remains useful architecture context. The fee routes gained more from changing the database read shape in a local experiment, and the current migration brief assigns fee business logic to Python.

1. Profile a representative permitted workload and identify a reproducible CPU, memory or throughput constraint. Compare optimized Python, NumPy/OpenCV/ONNX Runtime or PostgreSQL FTS and, if separately approved, PostgreSQL-native vector paths.
2. Prototype only the isolated operation. Define value ranges, rounding and equality, error contracts, explicit ownership, array layout, maximum sizes and deterministic fixtures.
3. Benchmark end-to-end with Python-to-C++ packing, allocation, model startup, binding overhead, GIL release where safe, concurrency, CPU and memory. Freeze thresholds and fixture mix before seeing results.
4. Prefer in-process pybind11 and CMake with GoogleTest, ASan, UBSan and TSan. Translate exceptions without leaking internals. Stress GIL/lifetime and cross-thread ownership. For exported models, check ONNX Runtime C++ parity, quantization tradeoffs and supported CPU/Linux builds.
5. Validate exact output or documented tolerance, worst-case input, fallback, wheel/ABI packaging, release ownership and license obligations. Consider one of vcpkg or Conan only if the build requires it. Consider a separate native service or Drogon only when isolation or deployment evidence rules out in-process integration.

A candidate advances only with correctness parity and repeatable end-to-end benefit at an agreed workload and cost. Keep a Python fallback during rollout. M0 selects no native production component. [Benchmarks](PERFORMANCE_BENCHMARK_PLAN.md)
