FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY lib ./lib
COPY test ./test
COPY *.cjs ./
# A volume mounted here takes this owner, so the service (not root) can create its database.
RUN mkdir /data && chown node:node /data
ENV NODE_NO_WARNINGS=1
USER node
EXPOSE 8080
