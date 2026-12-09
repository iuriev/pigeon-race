.PHONY: up down test verify clean-check

up:
	docker compose up --build

down:
	docker compose down

test:
	docker compose run --rm test

verify:
	@echo "scripts/verify.sh is added in Task 10" >&2; exit 1

clean-check:
	@echo "scripts/clean-clone-check.sh is added in Task 10" >&2; exit 1
