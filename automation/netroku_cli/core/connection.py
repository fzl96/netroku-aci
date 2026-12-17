from netmiko import (
    ConnectHandler,
    NetMikoTimeoutException,
    NetMikoAuthenticationException,
)
from rich.console import Console
from typing import Dict, Any

console = Console()


def get_connection(device_params: Dict[str, Any], return_error: bool = False):
    """
    Establishes a Netmiko connection to a device.
    """
    try:
        device = ConnectHandler(**device_params)
        device.enable()
        return (device, "") if return_error else device
    except (NetMikoTimeoutException, NetMikoAuthenticationException) as e:
        console.print(
            f"[red]Failed to connect to {device_params.get('host') or device_params.get('ip')}: {e}[/red]"
        )
        return (None, str(e)) if return_error else None
    except Exception as e:
        console.print(f"[red]An unexpected error occurred: {e}[/red]")
        return (None, str(e)) if return_error else None
