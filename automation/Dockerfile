FROM python:3.13-slim
WORKDIR /worker
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY service.py settings.py collectors.py branch.py commands.txt branch_commands.txt ./
COPY netroku_cli ./netroku_cli
COPY ntc_templates ./ntc_templates
COPY pm ./pm
ENV AUTOMATION_BIND=0.0.0.0 AUTOMATION_DATA=/data PYTHONDONTWRITEBYTECODE=1
RUN mkdir /data /backups && chown 10001:10001 /data /backups
USER 10001:10001
CMD ["python","service.py"]
