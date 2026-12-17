from pathlib import Path


def _download_latest_apic_snapshot(apic: dict, output_dir: Path) -> dict:
    try:
        import paramiko
    except ImportError as exc:
        return {
            "device": apic["device"],
            "status": "failed",
            "message": f"paramiko is required for APIC backup: {exc}",
            "backup_path": "",
        }

    ssh = None
    sftp = None
    try:
        ssh = paramiko.SSHClient()
        ssh.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        ssh.connect(
            apic["ip"],
            username=apic["username"],
            password=apic["password"],
            timeout=15,
            allow_agent=False,
            look_for_keys=False,
        )
        sftp = ssh.open_sftp()
        entries = sftp.listdir_attr("/data2/snapshots/")
        snapshots = [
            entry
            for entry in entries
            if Path(entry.filename).name == entry.filename
            and entry.filename.startswith("ce2_DailyAutoBackup")
            and entry.filename.endswith(".tar.gz")
        ]
        if not snapshots:
            return {
                "device": apic["device"],
                "status": "failed",
                "message": f"No DailyAutoBackup snapshots found on {apic['ip']}",
                "backup_path": "",
            }

        latest = sorted(snapshots, key=lambda entry: entry.filename)[-1]
        remote_path = f"/data2/snapshots/{latest.filename}"
        local_path = output_dir / f"{apic['site']}-{latest.filename}"
        partial = local_path.with_suffix(".part")
        sftp.get(remote_path, str(partial))
        if not latest.st_size or partial.stat().st_size != latest.st_size:
            raise IOError("Incomplete APIC snapshot")
        partial.rename(local_path)
        return {
            "device": apic["device"],
            "status": "success",
            "message": f"APIC snapshot downloaded for {apic['device']}",
            "backup_path": str(local_path),
            "size_bytes": latest.st_size,
        }
    except Exception as exc:
        return {
            "device": apic["device"],
            "status": "failed",
            "message": f"APIC backup failed for {apic['device']}: {exc}",
            "backup_path": "",
        }
    finally:
        if sftp is not None:
            sftp.close()
        if ssh is not None:
            ssh.close()


def _collect_backup_command_output(conn, command: str, read_timeout: int = 300) -> str:
    try:
        output = conn.send_command(
            command,
            delay_factor=4,
            strip_command=True,
            strip_prompt=True,
            read_timeout=read_timeout,
            expect_string=r"[>#]\s*$",
        )
        return str(output) if not isinstance(output, str) else output
    except Exception as exc:
        try:
            output = conn.send_command_timing(
                command,
                strip_command=True,
                strip_prompt=True,
                read_timeout=read_timeout,
            )
            output_text = str(output) if not isinstance(output, str) else output
            return (
                f"[NETROKU WARNING] send_command prompt detection failed: {exc}\n"
                f"[NETROKU WARNING] Collected output using send_command_timing fallback.\n"
                f"{output_text}"
            )
        except Exception as fallback_exc:
            return (
                f"[NETROKU COMMAND ERROR] {command}\n"
                f"send_command error: {exc}\n"
                f"send_command_timing error: {fallback_exc}"
            )
