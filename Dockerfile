# Stage 1: Build the Vite frontend SPA
FROM node:20-bookworm-slim AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# Stage 2: Build the Rust application
FROM rust:1.93-slim-bookworm AS builder

# Install required system dependencies (like OpenSSL for reqwest)
RUN apt-get update && apt-get install -y --no-install-recommends pkg-config libssl-dev && rm -rf /var/lib/apt/lists/*

ARG APP_VERSION=0.1.0

# Set working directory
WORKDIR /app

# Copy dependency manifests
COPY Cargo.toml Cargo.lock ./

# Create a dummy src/main.rs to pre-build dependencies
RUN mkdir src && \
    echo "fn main() {}" > src/main.rs && \
    cargo build --release && \
    rm -rf src

# Copy the actual source code, templates, and static files
# Note: Askama requires templates to be present during compilation!
COPY src src
COPY templates templates
COPY static static

# Touch main.rs to force recompilation of the actual code
RUN touch src/main.rs && APP_VERSION=$APP_VERSION cargo build --release

# Stage 2b: Test, coverage, and security audit stage
FROM rust:1.93-slim-bookworm AS tester
RUN apt-get update && apt-get install -y --no-install-recommends pkg-config libssl-dev curl && rm -rf /var/lib/apt/lists/* \
    && rustup component add llvm-tools-preview \
    && cargo install cargo-llvm-cov cargo-audit --locked
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY src src
COPY tests tests
COPY templates templates
COPY static static
COPY --from=frontend-builder /app/frontend/dist ./frontend/dist

# Stage 3: Create a minimal runtime image
FROM debian:bookworm-slim

# Install runtime dependencies (OpenSSL is needed for HTTPS requests)
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 && rm -rf /var/lib/apt/lists/*

# Create non-root user for running the application
RUN groupadd -r appuser -g 1000 && useradd -r -g appuser -u 1000 -d /app -s /sbin/nologin appuser

WORKDIR /app

# Copy the compiled binaries from the builder
COPY --from=builder /app/target/release/recipemanager ./
COPY --from=builder /app/target/release/hash_password ./

# Copy static assets (served directly by axum)
COPY --from=builder /app/static ./static
COPY --from=frontend-builder /app/frontend/dist ./frontend/dist

# Ensure the data directories exist and set appropriate permissions
RUN mkdir -p data/recipes data/uploads data/backups && chown -R appuser:appuser /app

USER appuser

# Expose the application port
EXPOSE 3000

# Set required environment variables
ENV HOST=0.0.0.0
ENV PORT=3000

# Health check using built-in TCP probe (no curl needed in runtime image)
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["/app/recipemanager", "--healthcheck"]

# Run the binary
CMD ["./recipemanager"]
