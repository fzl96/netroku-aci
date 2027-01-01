FROM python:3.13-slim AS base
WORKDIR /worker
ENV PYTHONDONTWRITEBYTECODE=1 PIP_DISABLE_PIP_VERSION_CHECK=1

# Both workers use these packages. Build them independently of Chromium.
FROM base AS network-deps
COPY requirements-network.txt .
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --no-compile --prefix=/install -r requirements-network.txt

FROM base AS legacy-worker
COPY --from=network-deps /install/ /usr/local/
COPY legacy_collector.py legacy_worker.py ./
COPY legacy_templates ./legacy_templates
USER 10001:10001
CMD ["python", "legacy_worker.py"]

FROM base AS backup-worker
COPY --from=network-deps /install/ /usr/local/
COPY backup_worker.py ./
COPY netroku_cli/backup.py ./netroku_cli/
RUN install -d -o 10001 -g 10001 /queue
USER 10001:10001
CMD ["python","backup_worker.py"]

FROM base AS automation
# WLC Checklist takes screenshots of controller web pages and pings one client.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY requirements-browser.txt .
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --no-compile -r requirements-browser.txt \
    && apt-get update \
    && apt-get install -y --no-install-recommends iputils-ping libatomic1 \
    && playwright install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/*

COPY --from=network-deps /install/ /usr/local/
COPY requirements-network.txt requirements.txt ./
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install --no-compile -r requirements.txt \
    && pip check \
    && install -d -o 10001 -g 10001 /data /backups

COPY service.py settings.py access.py dnac.py collectors.py options.py audit.py branches.py cutover.py advisories.py advisory_feed.py advisory_feed.json.gz advisory_rules.py advisory_upgrades.py wlc.py wlc_web.py branch.py commands.txt branch_commands.txt ./
COPY netroku_cli ./netroku_cli
COPY ntc_templates ./ntc_templates
COPY pm ./pm
ENV AUTOMATION_BIND=0.0.0.0 AUTOMATION_DATA=/data
USER 10001:10001
CMD ["python","service.py"]
