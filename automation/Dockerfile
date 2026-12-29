FROM python:3.13-slim
WORKDIR /worker
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
# WLC Checklist takes screenshots of controller web pages and pings one client.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN apt-get update \
    && apt-get install -y --no-install-recommends iputils-ping libatomic1 \
    && playwright install --with-deps --only-shell chromium \
    && rm -rf /var/lib/apt/lists/*
COPY service.py settings.py collectors.py options.py audit.py branches.py cutover.py advisories.py advisory_rules.py wlc.py wlc_web.py branch.py commands.txt branch_commands.txt ./
COPY netroku_cli ./netroku_cli
COPY ntc_templates ./ntc_templates
COPY legacy_collector.py legacy_worker.py ./
COPY legacy_templates ./legacy_templates
COPY pm ./pm
ENV AUTOMATION_BIND=0.0.0.0 AUTOMATION_DATA=/data PYTHONDONTWRITEBYTECODE=1
RUN mkdir /data /backups && chown 10001:10001 /data /backups
USER 10001:10001
CMD ["python","service.py"]
