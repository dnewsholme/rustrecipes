# syntax=docker/dockerfile:1
# Stage 1: Build the Vite frontend SPA
FROM node:20-bookworm-slim AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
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
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/app/target \
    mkdir -p src && \
    echo "fn main() {}" > src/main.rs && \
    cargo build --release && \
    rm -rf src

# Copy the actual source code, templates, and static files
# Note: Askama requires templates to be present during compilation!
COPY build.rs ./
COPY src src
COPY templates templates
COPY static static
COPY frontend/public/manifest.json ./frontend/public/manifest.json

# Touch main.rs to force recompilation of the actual code and copy artifacts out of cache mount
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    --mount=type=cache,target=/app/target \
    touch src/main.rs && \
    APP_VERSION=$APP_VERSION cargo build --release && \
    mkdir -p /out && \
    cp /app/target/release/recipemanager /app/target/release/hash_password /out/

# Stage 2b: Test, coverage, and security audit stage (prebuilt tools for fast CI)
FROM rust:1.93-slim-bookworm AS tester
ARG CARGO_AUDIT_VERSION=0.23.0
RUN apt-get update && apt-get install -y --no-install-recommends pkg-config libssl-dev curl ca-certificates tar gzip && rm -rf /var/lib/apt/lists/* \
    && rustup component add llvm-tools-preview \
    && ARCH="$(uname -m)" \
    && if [ "$ARCH" = "x86_64" ]; then TRIPLE="x86_64-unknown-linux-gnu"; MUSL_TRIPLE="x86_64-unknown-linux-musl"; else TRIPLE="aarch64-unknown-linux-gnu"; MUSL_TRIPLE="aarch64-unknown-linux-musl"; fi \
    && curl -fsSL "https://github.com/taiki-e/cargo-llvm-cov/releases/latest/download/cargo-llvm-cov-${TRIPLE}.tar.gz" | tar -xz -C /usr/local/cargo/bin \
    && (curl -fsSL "https://github.com/rustsec/rustsec/releases/download/cargo-audit%2Fv${CARGO_AUDIT_VERSION}/cargo-audit-${MUSL_TRIPLE}-v${CARGO_AUDIT_VERSION}.tgz" | tar -xz --strip-components=1 -C /usr/local/cargo/bin --wildcards '*/cargo-audit' || cargo install cargo-audit --locked) \
    && cargo llvm-cov --version && cargo audit --version
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY build.rs ./
COPY src src
COPY tests tests
COPY templates templates
COPY static static
COPY frontend/public/manifest.json ./frontend/public/manifest.json

# Stage 3: Create a minimal runtime image
FROM debian:bookworm-slim

# Install runtime dependencies (OpenSSL is needed for HTTPS requests)
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libssl3 && rm -rf /var/lib/apt/lists/*

# Create non-root user for running the application
RUN groupadd -r appuser -g 1000 && useradd -r -g appuser -u 1000 -d /app -s /sbin/nologin appuser

WORKDIR /app

# Copy the compiled binary from the builder (root:root, read-only)
COPY --from=builder /out/recipemanager ./

# Copy static assets (served directly by axum, root:root, read-only)
COPY --from=builder /app/static ./static
COPY --from=frontend-builder /app/frontend/dist ./frontend/dist

# Ensure the data directories exist and are writable only by appuser
RUN mkdir -p data/recipes data/uploads data/backups && chown -R appuser:appuser /app/data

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
