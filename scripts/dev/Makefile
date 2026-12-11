.PHONY: dev db check-db patch-tools

# Start both database and Next.js development server
dev: patch-tools db check-db
	next dev -p 3001

# Start Docker Compose in detached mode
db:
	cd ./containers/database && docker-compose up -d

# Check if database container is healthy
check-db:
	@echo "Waiting for database to be ready..."
	@until docker-compose -f ./containers/database/docker-compose.yml ps | grep "healthy"; do \
		echo "Waiting for database..."; \
		sleep 1; \
	done
	@echo "Database is ready!" 

# Build bsdiff/bspatch into node_modules/.bin, which npm scripts already have on PATH
patch-tools: node_modules/.bin/bsdiff node_modules/.bin/bspatch

node_modules/.bin/bsdiff: vendor/bsdiff/bsdiff.c
	cc -O2 $< -lbz2 -o $@

node_modules/.bin/bspatch: vendor/bsdiff/bspatch.c
	cc -O2 -Dbspatch_main=main $< -lbz2 -o $@
