# AppleDFU & Serial Workbench — Local macOS Run Guide

This workbench runs locally on a host Mac (`127.0.0.1`) to communicate directly with connected Apple Silicon Macs, Intel T2 Macs, iPhones, and iPads over USB-C / USB-PD.

---

## 1. Zero-Touch Installation & Launch

After exporting this project to your macOS machine, open Terminal in the project directory and run:

```bash
chmod +x setup_and_run.sh
./setup_and_run.sh
```

What `setup_and_run.sh` automates:
1. Checks and installs **Xcode Command Line Tools** if absent.
2. Installs **Homebrew** (if missing) and all required USB/firmware packages: `python@3.12`, `node`, `libusb`, `libimobiledevice`, `libirecovery`, `idevicerestore`, `usbmuxd`, `picocom`, `automake`, `autoconf`, `libtool`, `pkg-config`.
3. Clones and builds `AsahiLinux/macvdmtool` into `./tools/macvdmtool`.
4. Symlinks Apple Configurator's `cfgutil` into `./tools/cfgutil` if installed (falls back cleanly to `idevicerestore` otherwise).
5. Creates `./ipsw_cache/`, `./device_db/`, and `./serial_logs/`.
6. Provisions `./venv`, installs `backend/requirements.txt`, installs frontend dependencies, starts FastAPI on `http://127.0.0.1:8765`, launches Vite on `http://127.0.0.1:5173`, and opens the workbench automatically.

---

## 2. Cable Requirements (Critical)

- **Required for USB-C VDM DFU & Serial Debug (`macvdmtool`)**:
  - A **SuperSpeed USB 3.x (5Gbps / 10Gbps)** or **passive Thunderbolt 3/4** USB-C cable with all CC + SuperSpeed/SBU lines wired, OR an Apple Silicon host Mac connected directly to the target Mac's designated DFU port.
- **Do NOT use**:
  - Apple's standard white USB-C charging cable (USB 2.0 only — lacks SBU/SuperSpeed lines required for 1.2V UART serial debug and VDM triggering).
  - Unpowered USB hubs or dongles between the host Mac and target Mac's DFU port.

---

## 3. Designated DFU Port Locations

Only **one specific USB-C port** on each Mac supports DFU Mode and USB-PD Serial Console (`macvdmtool`).

| Mac Model | Designated DFU Port |
| --- | --- |
| **MacBook Air (M1, M2, M3, M4)** | Left side, **back port** (closest to hinge / MagSafe) |
| **MacBook Pro 13" (M1 / M2, 2 ports)** | Left side, **back port** (closest to hinge) |
| **MacBook Pro 14" & 16" (M1 / M2 / M3 / M4)** | Left side, **back port** (next to MagSafe 3) |
| **MacBook Pro 16" / 13" (Intel T2)** | Left side, **front port** (closest to trackpad/user) |
| **Mac mini (M1 / M2 / M2 Pro)** | Port **closest to Ethernet** |
| **Mac mini (M4 / M4 Pro)** | Back **center** Thunderbolt port |
| **Mac Studio (M1 / M2)** | Back Thunderbolt port **closest to power button** |
| **iMac 24" (M1 / M3 / M4)** | Back port **closest to power cord** |

---

## 4. Troubleshooting

- **Administrator prompt on DFU / Serial trigger**: Accessing Apple Silicon's HPM USB-PD controller via `macvdmtool` requires root privileges. The local bridge invokes macOS's native authorization sheet only for the VDM trigger—never running the whole web server as root.
- **Serial number shows `Cached` in DFU mode**: BootROM omits the string serial number while in DFU (`0x1227`). As soon as a device is seen once in Normal/Recovery mode (or entered manually in the workbench), the ECID-to-Serial link is persisted in `./device_db/devices.json` and restored automatically on future DFU boots.
- **No `/dev/cu.debug-console` found**: Unplug and flip the USB-C cable on the target DFU port, confirm you are using a USB 3/Thunderbolt data cable (not a charge cable), and ensure the host Mac is Apple Silicon for `macvdmtool` VDM support.
- **Offline Revive & Restore**: Place `.ipsw` files directly into `./ipsw_cache/` or drop them into the workbench's IPSW Cache panel. The workbench never requires internet access once a matching `.ipsw` is cached locally.
