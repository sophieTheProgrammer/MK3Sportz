# Shortcuts for the MK3 Sportz site.  `make` starts it in the background; `make help` lists the rest.

# Make doesn't read ~/.bashrc, so load nvm's Node when it's installed.
SHELL := /bin/bash
.ONESHELL:
NVM := export NVM_DIR="$$HOME/.nvm"; [ -s "$$NVM_DIR/nvm.sh" ] && . "$$NVM_DIR/nvm.sh" >/dev/null;

# The background server: its process id and its output.
PID_FILE := .server.pid
LOG_FILE := server.log
RUNNING = { [ -f $(PID_FILE) ] && kill -0 "$$(cat $(PID_FILE))" 2>/dev/null; }

.DEFAULT_GOAL := start
.PHONY: start stop restart status logs install env brand test help

start: node_modules .env ## Start the site in the background
	@if $(RUNNING); then
	  echo "Already running (pid $$(cat $(PID_FILE))). Use 'make restart' to restart it."
	  exit 0
	fi
	$(NVM)
	# setsid detaches the server from this terminal, so it keeps running after the prompt returns
	setsid nohup npm start > $(LOG_FILE) 2>&1 < /dev/null &
	echo $$! > $(PID_FILE)
	for i in $$(seq 75); do
	  if grep -q "is running at" $(LOG_FILE); then
	    grep -v '^>' $(LOG_FILE) | sed '/^$$/d'
	    echo "Running in the background (pid $$(cat $(PID_FILE))). 'make logs' to watch it, 'make stop' to stop it."
	    exit 0
	  fi
	  if ! $(RUNNING); then
	    echo "The site didn't start:"
	    if grep -q EADDRINUSE $(LOG_FILE); then
	      grep -m1 -o 'address already in use.*' $(LOG_FILE)
	      echo "Is it already running in another terminal? Stop that copy (Ctrl+C there), then run 'make' again."
	    else
	      grep -v '^>' $(LOG_FILE) | sed '/^$$/d'
	    fi
	    rm -f $(PID_FILE)
	    exit 1
	  fi
	  sleep 0.2
	done
	echo "Still starting. Check 'make logs'."

stop: ## Stop the background site
	@if ! $(RUNNING); then
	  rm -f $(PID_FILE)
	  echo "Not running."
	  exit 0
	fi
	pid=$$(cat $(PID_FILE))
	# Stop the whole process group (npm and the node server it runs)
	kill -TERM -- -$$pid 2>/dev/null || kill -TERM $$pid
	for i in $$(seq 50); do kill -0 -- -$$pid 2>/dev/null || break; sleep 0.1; done
	kill -KILL -- -$$pid 2>/dev/null || true
	rm -f $(PID_FILE)
	echo "Stopped."

restart: ## Restart the background site
	@$(MAKE) --no-print-directory stop
	$(MAKE) --no-print-directory start

status: ## Show whether the site is running
	@if $(RUNNING); then
	  echo "Running (pid $$(cat $(PID_FILE)))."
	  grep -m1 "is running at" $(LOG_FILE)
	else
	  echo "Not running. Start it with 'make'."
	fi

logs: ## Follow the site's output (Ctrl+C stops following, not the site)
	@if [ ! -f $(LOG_FILE) ]; then echo "No log yet. Start the site with 'make'."; exit 0; fi
	tail -n 50 -f $(LOG_FILE)

install: ## Install npm dependencies
	@$(NVM) npm install

node_modules: package.json package-lock.json
	@$(NVM) npm install
	touch node_modules

env: .env ## Create .env from .env.example (if missing)

.env:
	@cp .env.example .env
	sed -i "s/^SESSION_SECRET=.*/SESSION_SECRET=$$(openssl rand -hex 32)/" .env
	echo "Created .env. Fill in GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and ADMIN_EMAILS."

brand: node_modules ## Rebuild brand assets from brand-originals/
	@$(NVM) npm run build:brand

test: node_modules ## Run the automated tests (no AWS account needed)
	@$(NVM) npm test

help: ## List the make targets
	@grep -E '^[a-z]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  make %-8s %s\n", $$1, $$2}'
