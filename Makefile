.PHONY: help dev build build-win build-mac build-linux

help: ## 显示可用命令
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

dev: ## 启动开发模式 (yarn run electron:serve)
	yarn run electron:serve

build: ## 构建全平台 (yarn run electron:build)
	yarn run electron:build

build-win: ## 构建 Windows (yarn run electron:build-win)
	yarn run electron:build-win

build-mac: ## 构建 macOS (yarn run electron:build-mac)
	yarn run electron:build-mac

build-linux: ## 构建 Linux (yarn run electron:build-linux)
	yarn run electron:build-linux
