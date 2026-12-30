FROM node:24.21.0-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY apps ./apps
COPY packages ./packages
COPY tsconfig.json ./
RUN pnpm build && pnpm prune --prod

FROM node:24.21.0-bookworm-slim AS runtime
WORKDIR /app
COPY --from=build --chown=node:node /app /app
RUN mkdir -p /app/.safar-data && chown node:node /app/.safar-data
USER node
ENV HOST=0.0.0.0 PORT=4310 NODE_OPTIONS=--max-old-space-size=320
EXPOSE 4310
HEALTHCHECK --interval=30s --timeout=4s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4310) + '/api/v1/ready').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "--import", "tsx", "apps/api/main.ts"]

FROM runtime AS standard

FROM runtime AS screening
USER root
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv python3-dev tesseract-ocr tesseract-ocr-eng cmake build-essential libopenblas-dev \
  && python3 -m venv /opt/screening \
  && /opt/screening/bin/pip install --no-cache-dir 'setuptools<81' wheel \
  && CMAKE_BUILD_PARALLEL_LEVEL=1 /opt/screening/bin/pip install --no-cache-dir 'numpy<2' Pillow pytesseract 'pypdfium2>=4.30,<6' 'dlib==19.24.6' 'face-recognition==1.3.0' \
  && /opt/screening/bin/python -I -c "import pypdfium2, face_recognition, pytesseract; print(pytesseract.get_tesseract_version())"
ENV SCREENING_PYTHON=/opt/screening/bin/python
USER node
RUN /opt/screening/bin/python -I -c "import base64, io, json, subprocess, sys; from PIL import Image; buf=io.BytesIO(); Image.new('RGB',(256,256),'white').save(buf,'PNG'); data=json.dumps([base64.b64encode(buf.getvalue()).decode()]*2); result=json.loads(subprocess.check_output([sys.executable,'-I','apps/api/screening.py'],input=data,text=True,timeout=60)); assert result['issue']=='missing' and result['distance'] is None"
