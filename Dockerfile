FROM node:24-slim

# LABLINK_DB_PATH points at /tmp: container data is ephemeral and reseeds
# on restart. Mount a volume and override LABLINK_DB_PATH for persistence.
# Pass secrets (GEMINI_API_KEY, LABLINK_SESSION_SECRET, ...) at runtime via
# your platform's secret settings — never bake them into the image.
ENV NODE_ENV=production \
    PORT=8080 \
    LABLINK_DB_PATH=/tmp/lablink.sqlite

WORKDIR /app
# No third-party dependencies and no build step: copy only runtime files
# (.dockerignore is an allowlist, so .env/databases/tests stay out).
COPY --chown=node:node package.json ./
COPY --chown=node:node server ./server
COPY --chown=node:node public ./public
RUN mkdir -p /app/data && chown node:node /app/data

USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/index.js"]
