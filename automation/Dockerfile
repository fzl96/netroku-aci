FROM python:3.13-slim AS network-base
WORKDIR /worker
ENV PYTHONDONTWRITEBYTECODE=1
COPY requirements-network.txt .
RUN pip install --no-cache-dir -r requirements-network.txt

FROM network-base AS legacy-worker
COPY legacy_collector.py legacy_worker.py ./
COPY legacy_templates ./legacy_templates
USER 10001:10001
CMD ["python", "legacy_worker.py"]

FROM network-base AS automation
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
# WLC Checklist takes screenshots of controller web pages and pings one client.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN apt-get update \
    && apt-get install -y --no-install-recommends iputils-ping libatomic1 \
    && playwright install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/*
COPY service.py settings.py access.py dnac.py collectors.py options.py audit.py branches.py cutover.py advisories.py advisory_feed.py advisory_feed.json.gz advisory_rules.py advisory_upgrades.py wlc.py wlc_web.py branch.py commands.txt branch_commands.txt ./
COPY netroku_cli ./netroku_cli
COPY ntc_templates ./ntc_templates
COPY pm ./pm
ENV AUTOMATION_BIND=0.0.0.0 AUTOMATION_DATA=/data
RUN mkdir /data /backups && chown 10001:10001 /data /backups
USER 10001:10001
CMD ["python","service.py"]
