FROM oven/bun:1.3.14-slim
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile
ENV NODE_ENV=production
COPY src ./src
COPY migrations ./migrations
RUN mkdir /data && chown bun:bun /data
ENV DB_PATH=/data/sunshine.db PORT=8080
VOLUME /data
USER bun
EXPOSE 8080
CMD ["bun", "src/server.ts"]
