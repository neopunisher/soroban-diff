# `make demo` installs dependencies, runs the tests and diffs the two sample contracts.
.PHONY: test demo
test:
	cd cli && npm install && npm test

demo: test
	cd cli && node soroban-diff.mjs ../samples/sample_v1.wasm ../samples/sample_v2.wasm; test $$? -eq 2
