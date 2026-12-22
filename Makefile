# Shortcuts for the MK3 Sportz site.  Run `make` to start it, `make help` for the rest.

# Make doesn't read ~/.bashrc, so load nvm's Node when it's installed.
SHELL := /bin/bash
NVM := export NVM_DIR="$$HOME/.nvm"; [ -s "$$NVM_DIR/nvm.sh" ] && . "$$NVM_DIR/nvm.sh" >/dev/null;

.DEFAULT_GOAL := start
.PHONY: start install env brand help

start: node_modules .env ## Start the site at http://localhost:8000/
	@$(NVM) npm start

install: ## Install npm dependencies
	@$(NVM) npm install

node_modules: package.json package-lock.json
	@$(NVM) npm install
	@touch node_modules

env: .env ## Create .env from .env.example (if missing)

.env:
	@cp .env.example .env
	@sed -i "s/^SESSION_SECRET=.*/SESSION_SECRET=$$(openssl rand -hex 32)/" .env
	@echo "Created .env. Fill in GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and ADMIN_EMAILS."

brand: node_modules ## Rebuild brand assets from brand-originals/
	@$(NVM) npm run build:brand

help: ## List the make targets
	@grep -E '^[a-z]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-8s %s\n", $$1, $$2}'
