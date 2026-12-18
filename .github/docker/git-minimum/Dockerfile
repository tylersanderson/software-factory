FROM alpine:3.16@sha256:452e7292acee0ee16c332324d7de05fa2c99f9994ecc9f0779c602916a672ae4

ARG NODE_VERSION=22.23.3
ARG NODE_SHA256=0564c678817e6b6fd7860689283185cecdf42e644135b45636094757b9a7922b
ARG LIBGCC_VERSION=13.2.1_git20231014-r0
ARG LIBSTDCXX_VERSION=13.2.1_git20231014-r0

RUN apk add --no-cache \
      ca-certificates \
      curl \
      git=2.36.6-r0 \
      tar \
      xz \
    && apk add --no-cache \
      --repository=https://dl-cdn.alpinelinux.org/alpine/v3.19/main \
      libgcc=${LIBGCC_VERSION} \
      libstdc++=${LIBSTDCXX_VERSION} \
    && curl -fsSLo /tmp/node.tar.xz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64-musl.tar.xz" \
    && echo "${NODE_SHA256}  /tmp/node.tar.xz" | sha256sum -c - \
    && tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 \
    && rm /tmp/node.tar.xz \
    && node --version \
    && git --version

WORKDIR /repo
CMD ["node", "/repo/scripts/minimum-git-smoke.mjs", "/repo"]
