# The chirper app on bunavel, from this repository's source. Build from the repository root:
#   docker build -f bench/chirper/Dockerfile -t ltsbench-bunavel .
# Same runtime image as the harness's lts-bun service, and like it, runs TypeScript from source.
FROM oven/bun:1.4.5
WORKDIR /bench/bunavel
COPY packages/ packages/
COPY bench/chirper/ bench/chirper/
# A workspace of just the framework packages and the app. They have no third-party runtime
# dependencies, so the install links workspace packages and installs no third-party package. It
# still needs the registry to resolve the manifests the packages' dev and peer entries name.
RUN printf '{"name":"chirper-image","private":true,"workspaces":["packages/*","bench/chirper"]}\n' > package.json \
  && bun install --omit=dev --omit=peer --omit=optional \
  && rm -rf /root/.bun/install/cache
WORKDIR /bench/bunavel/bench/chirper
ENV APP_ENV=production APP_DEBUG=false PORT=8000
EXPOSE 8000
ENTRYPOINT ["bun", "src/main.ts"]
CMD ["serve"]
