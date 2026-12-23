# The container the end-to-end test runs in: Xvfb, the libraries Electron needs, and ImageMagick for screenshots.
# No Node and no AgEnD in the image: the repository is mounted read-only, and everything runs on AgEnD's bundled Node.
# Ubuntu 22.04 on purpose: the same C library as the machine that ran `npm ci`, so the installed native modules load.
FROM ubuntu:22.04
ARG UID=1000
ARG GID=1000
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      xvfb imagemagick x11-utils ca-certificates fonts-liberation \
      libgtk-3-0 libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxkbcommon0 \
      libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2 libpango-1.0-0 libcairo2 \
      libx11-xcb1 libxcb-dri3-0 libxshmfence1 libxss1 libxtst6 libdbus-1-3 libnotify4 libsecret-1-0 \
 && rm -rf /var/lib/apt/lists/*
RUN groupadd -g "$GID" rig && useradd -m -u "$UID" -g "$GID" -s /bin/bash rig
USER rig
WORKDIR /home/rig
