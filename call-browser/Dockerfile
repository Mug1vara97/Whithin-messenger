FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-liberation fonts-noto-color-emoji ca-certificates && rm -rf /var/lib/apt/lists/* && pip install --no-cache-dir playwright==1.56.0 aiohttp==3.13.5
ENV HOME=/tmp PYTHONDONTWRITEBYTECODE=1
WORKDIR /opt/call
USER 10001:10001
CMD ["python","-u","browser.py"]
