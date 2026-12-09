.PHONY: up down test verify clean-check

up:
	docker compose up --build

down:
	docker compose down

test:
	docker compose run --rm --build test

verify:
	scripts/verify.sh

clean-check:
	scripts/clean-clone-check.sh
