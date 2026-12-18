import re
from concurrent.futures import ThreadPoolExecutor
from openpyxl import Workbook
from netroku_cli.lib.aci import aci_client
from typing import Dict, List


class ACIHealthChecker:
    def __init__(self, console):
        self.console = console
        self.health_threshold = 90
        self.cpu_mem_threshold = 75
        self.interface_threshold = 0

    def format_uptime(self, raw: str) -> str:
        if not raw or ":" not in raw:
            return raw
        try:
            days, hours, minutes, rest = raw.split(":", 3)
            seconds = rest.split(".")[0]
            days, hours, minutes, seconds = (
                int(days),
                int(hours),
                int(minutes),
                int(seconds),
            )
            return f"{days}d {hours}h {minutes}m {seconds}s"
        except Exception:
            return raw

    def process_apic_data(self, data: Dict) -> List[Dict]:
        nodes = []
        if not data:
            return nodes

        if (
            isinstance(data, dict)
            and "infraWiNode" in data
            and isinstance(data["infraWiNode"], list)
        ):
            for node in data["infraWiNode"]:
                attrs = node.get("attributes", {}) if isinstance(node, dict) else {}
                name = attrs.get("nodeName") or attrs.get("name") or attrs.get("id", "")
                serial = attrs.get("mbSn") or attrs.get("serial", "")
                nodes.append(
                    {
                        "name": name,
                        "serial": serial,
                        "mode": attrs.get("apicMode", ""),
                        "status": attrs.get("operSt", ""),
                        "health_str": attrs.get("health", "unknown"),
                        "health": 100
                        if str(attrs.get("health", "")).lower() in ["fully-fit", "100"]
                        else 50
                        if str(attrs.get("health", "")).lower() == "degraded"
                        else int(attrs.get("health", 0) or 0),
                    }
                )
            return nodes

        imdata = data.get("imdata") if isinstance(data, dict) else None
        if not imdata:
            return nodes

        for entry in imdata:
            if not isinstance(entry, dict):
                continue
            class_key = next(iter(entry.keys()), None)
            if not class_key:
                continue
            obj = entry.get(class_key, {})
            attrs = obj.get("attributes", {})
            name = attrs.get("nodeName") or attrs.get("name") or attrs.get("id") or ""
            serial = attrs.get("mbSn") or attrs.get("serial") or ""
            ip = attrs.get("oobMgmtAddr", "") or attrs.get("address", "")
            health_str = attrs.get("health") or attrs.get("healthRollup") or ""
            try:
                numeric_health = int(attrs.get("health", attrs.get("cur", 0)) or 0)
            except Exception:
                numeric_health = (
                    100
                    if str(health_str).lower() in ["fully-fit", "fully fit"]
                    else 50
                    if str(health_str).lower() == "degraded"
                    else 0
                )

            nodes.append(
                {
                    "name": name,
                    "serial": serial,
                    "ip": ip,
                    "mode": attrs.get("apicMode", ""),
                    "status": attrs.get("operSt", attrs.get("status", "")),
                    "health_str": health_str if health_str else str(numeric_health),
                    "health": numeric_health,
                }
            )
        return nodes

    def process_leaf_spine(
        self, top_data: Dict, cpu_data: Dict, mem_data: Dict
    ) -> List[Dict]:
        nodes = []
        if not top_data or "imdata" not in top_data:
            return nodes

        cpu_map: Dict[str, float] = {}
        mem_map: Dict[str, float] = {}

        if cpu_data and "imdata" in cpu_data:
            for c in cpu_data.get("imdata", []):
                obj_key = next(iter(c.keys()), None)
                if not obj_key:
                    continue
                attrs = c[obj_key].get("attributes", {})
                dn = attrs.get("dn", "")
                m = re.search(r"node-(\d+)", dn)
                node_id = m.group(1) if m else None
                try:
                    util = float(attrs.get("userAvg", 0)) + float(
                        attrs.get("kernelAvg", 0)
                    )
                except:
                    util = float(attrs.get("util", 0) or 0)
                if node_id:
                    cpu_map[node_id] = util

        if mem_data and "imdata" in mem_data:
            for m in mem_data.get("imdata", []):
                obj_key = next(iter(m.keys()), None)
                if not obj_key:
                    continue
                attrs = m[obj_key].get("attributes", {})
                dn = attrs.get("dn", "")
                nm = re.search(r"node-(\d+)", dn)
                node_id = nm.group(1) if nm else None
                try:
                    mem_val = float(attrs.get("PercUsedMemoryAvg", 0))
                except:
                    try:
                        total = float(attrs.get("totalAvg", 0))
                        mem_val = (
                            (float(attrs.get("usedAvg", 0)) / total * 100)
                            if total > 0
                            else 0
                        )
                    except:
                        mem_val = 0
                if node_id:
                    mem_map[node_id] = mem_val

        for item in top_data.get("imdata", []):
            class_key = next(iter(item.keys()), None)
            if not class_key:
                continue
            attr = item[class_key].get("attributes", {})
            role = (attr.get("role") or "").lower()
            if role not in ["leaf", "spine"]:
                continue

            health_score = 0
            try:
                health_score = int(attr.get("health", 0) or 0)
            except:
                pass

            node_id = str(attr.get("id") or "").replace("node-", "")
            nodes.append(
                {
                    "name": attr.get("name", ""),
                    "role": role,
                    "serial": attr.get("serial", ""),
                    "ip": attr.get("oobMgmtAddr", attr.get("address", "")),
                    "version": attr.get("version", ""),
                    "uptime": attr.get("systemUpTime", ""),
                    "health": health_score,
                    "cpu": cpu_map.get(node_id, 0),
                    "memory": mem_map.get(node_id, 0),
                }
            )
        return nodes

    def process_faults(self, data: Dict) -> List[Dict]:
        faults = []
        if not data or "imdata" not in data:
            return faults
        for f in data.get("imdata", []):
            class_key = next(iter(f.keys()), None)
            if not class_key:
                continue
            attr = f[class_key].get("attributes", {})
            faults.append(
                {
                    "severity": attr.get("severity", ""),
                    "code": attr.get("code", ""),
                    "description": attr.get("descr", ""),
                    "last_change": attr.get("lastTransition", ""),
                    "dn": attr.get("dn", ""),
                }
            )
        return faults

    def process_interface_errors(self, data: Dict, error_type: str) -> List[Dict]:
        interfaces = []
        if not data:
            return interfaces

        # Some ACI getters return {"imdata": [...]} while others return [...].
        imdata = data.get("imdata", []) if isinstance(data, dict) else data
        if not isinstance(imdata, list):
            return interfaces

        key_map = {
            "fcs": ["fCSErrors", "fcsErrors", "errors"],
            "crc": ["cRCAlignErrors", "crcAlignErrors", "fCSErrors", "errors"],
            "drop": ["bufferdroppkts", "bufferDropPkts", "dropPkts", "errors"],
            "output": ["errors", "outErrors"],
        }
        keys = key_map.get(error_type, [])

        for item in imdata:
            class_key = next(iter(item.keys()), None)
            if not class_key:
                continue
            attr = item[class_key].get("attributes", {})
            errors = 0
            for k in keys:
                try:
                    errors = int(attr.get(k, 0) or 0)
                except Exception:
                    errors = 0
                if errors > 0:
                    break
            if errors > self.interface_threshold:
                dn = attr.get("dn", "")
                m_int = re.search(r"(phys|aggr)-\[(.*?)\]", dn)
                m_node = re.search(r"node-(\d+)", dn)
                interfaces.append(
                    {
                        "node": f"node-{m_node.group(1)}" if m_node else "Unknown",
                        "interface": m_int.group(2) if m_int else "Unknown",
                        f"{error_type}_errors": errors,
                        "dn": dn,
                    }
                )
        return interfaces

    def run_health_check(self, devices, output_path, progress=None, task=None, workers=1):
        all_apic = []
        all_nodes = []
        all_faults = []
        all_fcs = []
        all_crc = []
        all_drop = []
        all_output = []

        def collect(pair):
            name, dev = pair
            apic_ip = dev["host"]
            username = dev["username"]
            password = dev["password"]

            def _advance():
                if progress and task:
                    progress.advance(task)

            try:
                cookies, _ = aci_client.login(apic_ip, username, password)
                _advance()

                # Fetch all data
                apic_raw = aci_client.get_apic_health(cookies, apic_ip)
                _advance()
                top_raw = aci_client.get_top_system(cookies, apic_ip)
                _advance()
                faults_raw = aci_client.get_faults(cookies, apic_ip)
                _advance()
                cpu_raw = aci_client.get_cpu_data(cookies, apic_ip)
                _advance()
                mem_raw = aci_client.get_mem_data(cookies, apic_ip)
                _advance()
                fabric_health = aci_client.get_fabric_health(cookies, apic_ip)
                _advance()
                fcs_raw = aci_client.get_fcs_errors(cookies, apic_ip)
                _advance()
                crc_raw = aci_client.get_crc_errors(cookies, apic_ip)
                _advance()
                drop_raw = aci_client.get_drop_errors(cookies, apic_ip)
                _advance()
                output_raw = aci_client.get_output_errors(cookies, apic_ip)
                _advance()

                # Process data
                apic_nodes = self.process_apic_data(apic_raw)
                leaf_spine_nodes = self.process_leaf_spine(top_raw, cpu_raw, mem_raw)
                faults = self.process_faults({"imdata": faults_raw})
                fcs_errors = self.process_interface_errors(fcs_raw, "fcs")
                crc_errors = self.process_interface_errors(crc_raw, "crc")
                drop_errors = self.process_interface_errors(drop_raw, "drop")
                output_errors = self.process_interface_errors(output_raw, "output")

                # Tag all records with site name
                for n in apic_nodes:
                    n["site"] = name
                for n in leaf_spine_nodes:
                    n["site"] = name
                for f in faults:
                    f["site"] = name
                for e in fcs_errors:
                    e["site"] = name
                for e in crc_errors:
                    e["site"] = name
                for e in drop_errors:
                    e["site"] = name
                for e in output_errors:
                    e["site"] = name

                # Print Generic Report
                self.print_generic_report(
                    name, fabric_health, apic_nodes, leaf_spine_nodes
                )

                self.console.print(
                    f"[green]✓ Health check completed for {name}[/green]"
                )

                return apic_nodes, leaf_spine_nodes, faults, fcs_errors, crc_errors, drop_errors, output_errors
            except Exception as e:
                self.console.print(f"[red]Error checking health for {name}: {type(e).__name__}[/red]")
                return None

        with ThreadPoolExecutor(max_workers=workers) as pool:
            for result in pool.map(collect, devices.items()):
                if result is None:
                    continue
                apic_nodes, leaf_spine_nodes, faults, fcs_errors, crc_errors, drop_errors, output_errors = result
                all_apic.extend(apic_nodes)
                all_nodes.extend(leaf_spine_nodes)
                all_faults.extend(faults)
                all_fcs.extend(fcs_errors)
                all_crc.extend(crc_errors)
                all_drop.extend(drop_errors)
                all_output.extend(output_errors)



        wb = Workbook()
        if wb.active:
            wb.remove(wb.active)

        self.write_category_sheets(
            wb, all_apic, all_nodes, all_faults,
            all_fcs, all_crc, all_drop, all_output,
        )

        wb.save(output_path)
        return {
            "report_path": output_path,
            "summary": self.build_run_summary(
                all_apic, all_nodes, all_faults, all_crc, all_drop, all_output
            ),
        }

    def build_run_summary(
        self, apic_nodes, leaf_spine_nodes, faults, crc_errors, drop_errors, output_errors
    ):
        summary = {
            "sites_checked": 0,
            "total_faults": len(faults),
            "total_crc_interfaces": len(crc_errors),
            "total_drop_interfaces": len(drop_errors),
            "total_output_interfaces": len(output_errors),
            "sites": {},
        }

        site_names = set()
        for record in apic_nodes + leaf_spine_nodes + faults + crc_errors + drop_errors + output_errors:
            site = record.get("site")
            if not site:
                continue
            site_names.add(site)
            summary["sites"].setdefault(
                site,
                {
                    "high_cpu_nodes": 0,
                    "high_memory_nodes": 0,
                    "fault_count": 0,
                    "crc_interfaces": 0,
                    "drop_interfaces": 0,
                    "output_interfaces": 0,
                },
            )

        for node in leaf_spine_nodes:
            site = node.get("site")
            if not site:
                continue
            site_summary = summary["sites"][site]
            if node.get("cpu", 0) > self.cpu_mem_threshold:
                site_summary["high_cpu_nodes"] += 1
            if node.get("memory", 0) > self.cpu_mem_threshold:
                site_summary["high_memory_nodes"] += 1

        for record in faults:
            site = record.get("site")
            if site:
                summary["sites"][site]["fault_count"] += 1
        for record in crc_errors:
            site = record.get("site")
            if site:
                summary["sites"][site]["crc_interfaces"] += 1
        for record in drop_errors:
            site = record.get("site")
            if site:
                summary["sites"][site]["drop_interfaces"] += 1
        for record in output_errors:
            site = record.get("site")
            if site:
                summary["sites"][site]["output_interfaces"] += 1

        summary["sites_checked"] = len(site_names)
        return summary

    def print_generic_report(self, name, fabric_health, apic_nodes, leaf_spine_nodes):
        self.console.print(f"\n[bold underline]Health Summary: {name}[/bold underline]")
        status_color = "green" if fabric_health >= self.health_threshold else "red"
        self.console.print(
            f"Fabric Health Score: [{status_color}]{fabric_health}%[/{status_color}]"
        )

        self.console.print(f"APIC Controllers ({len(apic_nodes)}):")
        for n in apic_nodes:
            self.console.print(f"  - {n.get('name')}: {n.get('status')}")

        self.console.print(f"Leaf/Spine Nodes ({len(leaf_spine_nodes)}):")
        for n in leaf_spine_nodes:
            if n.get("health", 0) < self.health_threshold:
                self.console.print(
                    f"  - [red]![/red] {n.get('name')} (Health: {n.get('health')}%)"
                )
            elif (
                n.get("cpu", 0) > self.cpu_mem_threshold
                or n.get("memory", 0) > self.cpu_mem_threshold
            ):
                self.console.print(
                    f"  - [yellow]![/yellow] {n.get('name')} (CPU: {n.get('cpu', 0):.1f}%, Mem: {n.get('memory', 0):.1f}%)"
                )
        self.console.print("")

    def write_category_sheets(
        self, wb, apic_nodes, leaf_spine_nodes, faults,
        fcs_errors, crc_errors, drop_errors, output_errors,
    ):
        # APIC
        ws = wb.create_sheet(title="APIC")
        ws.append(["Site", "Hostname", "Serial", "IP", "Mode", "Status"])
        for n in apic_nodes:
            ws.append(
                [
                    n.get("site"),
                    n.get("name"),
                    n.get("serial"),
                    n.get("ip"),
                    n.get("mode"),
                    n.get("status"),
                ]
            )

        # Nodes
        ws = wb.create_sheet(title="Nodes")
        ws.append(
            [
                "Site",
                "Hostname",
                "Role",
                "Serial",
                "IP",
                "Version",
                "Uptime",
                "Health",
                "CPU",
                "Memory",
            ]
        )
        for n in leaf_spine_nodes:
            ws.append(
                [
                    n.get("site"),
                    n.get("name"),
                    n.get("role"),
                    n.get("serial"),
                    n.get("ip"),
                    n.get("version"),
                    self.format_uptime(n.get("uptime")),
                    n.get("health"),
                    f"{n.get('cpu', 0):.1f}%",
                    f"{n.get('memory', 0):.1f}%",
                ]
            )

        # Faults
        ws = wb.create_sheet(title="Faults")
        ws.append(["Site", "Severity", "Code", "Description", "Last Change", "DN"])
        for f in faults:
            ws.append(
                [
                    f.get("site"),
                    f.get("severity"),
                    f.get("code"),
                    f.get("description"),
                    f.get("last_change"),
                    f.get("dn"),
                ]
            )

        # Errors
        for err_type, err_list in [
            ("FCS", fcs_errors),
            ("CRC", crc_errors),
            ("Drop", drop_errors),
            ("Output", output_errors),
        ]:
            ws = wb.create_sheet(title=f"{err_type} Errors")
            ws.append(["Site", "Node", "Interface", f"{err_type} Errors", "DN"])
            err_key = f"{err_type.lower()}_errors"
            for e in err_list:
                ws.append(
                    [e.get("site"), e.get("node"), e.get("interface"), e.get(err_key), e.get("dn")]
                )
