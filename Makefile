.PHONY: build package package-darwin-arm64 package-darwin-x64 package-linux-arm64 package-linux-x64 package-win32-x64 package-all tsc clean lint watch test pretest test1 test-release updatecwf updateagent benchmark benchmark-isolated

.DEFAULT_GOAL := build

export MSYS_NO_PATHCONV := 1
export MSYS2_ARG_CONV_EXCL := *

RUN := node scripts/run.js

build:       ; @$(RUN) build
lint:        ; @$(RUN) lint
tsc:         ; @$(RUN) tsc
pretest:     ; @$(RUN) pretest
test:        ; @$(RUN) test
clean:       ; @$(RUN) clean
updatecwf:   ; @$(RUN) updatecwf
updateagent: ; @$(RUN) updateagent

# Runs just one test.
# Example: make test1 TEST='workspace-watch'
test1:       ; @$(RUN) test1

watch:
	npm run watch

package: lint pretest
	npm i
	$(MAKE) updatecwf
	$(MAKE) updateagent
	test -z "$$(git status --porcelain)" || (echo "Error: Working directory must be clean (per git status)" && exit 1); \
	node -e "const fs=require('fs');const f='.vscodeignore';fs.writeFileSync(f,fs.readFileSync(f,'utf8').split('\n').filter(l=>!l.startsWith('cs-*')).join('\n'))"; \
	node ./scripts/bundle-cli-for-current-platform.js; \
	npx @vscode/vsce@4.0.0 package; \
	git checkout .vscodeignore; \

package-darwin-arm64: lint pretest
	npm i
	node ./scripts/package-platform.js darwin arm64

package-darwin-x64: lint pretest
	npm i
	node ./scripts/package-platform.js darwin x64

package-linux-arm64: lint pretest
	npm i
	node ./scripts/package-platform.js linux arm64

package-linux-x64: lint pretest
	npm i
	node ./scripts/package-platform.js linux x64

package-win32-x64: lint pretest
	npm i
	node ./scripts/package-platform.js win32 x64

package-all: package-darwin-arm64 package-darwin-x64 package-linux-arm64 package-linux-x64 package-win32-x64

# Performance benchmarks. Add "ITERATIONS=n" to override the per scenario iteration count.
benchmark: pretest
	$(if $(ITERATIONS),CS_BENCH_ITERATIONS=$(ITERATIONS) )npm run benchmark

# Fresh Node process and cs-ide server per side, repeated CS_BENCH_ROUNDS times (default 3).
# Requires CS_BENCH_BEFORE_BIN and CS_BENCH_AFTER_BIN.
benchmark-isolated: pretest
	node scripts/isolated-benchmark.js

test-release:
	npm run release:test -- $(if $(BUMP),$(BUMP),patch)
