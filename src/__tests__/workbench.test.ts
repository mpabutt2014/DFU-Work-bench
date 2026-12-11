import { describe, expect, it } from 'vitest';
import {
  APPLE_CHECKPOINT_CATALOG,
  DFU_PORT_SPECS,
  buildFallbackWorkflowProfile,
  compareSemver,
  createPreviewData,
  decodeCheckpointLocally,
  decodeDfuErrorLocally,
  getUsbPidLabel,
  inferFirmwareKind,
} from '../data/dfuPorts';
import type { ConnectedDevice } from '../types';

function makeStubDevice(overrides: Partial<ConnectedDevice>): ConnectedDevice {
  return {
    ecid: '0x0001000200030004',
    ecidDecimal: '281483566841860',
    udid: 'test-udid',
    productType: 'Mac16,5',
    modelName: 'Test Mac',
    chipId: '0x6041',
    boardId: '0x0A',
    mode: 'DFU',
    serialNumber: 'C02TEST00001',
    serialSource: 'cached',
    usbLocation: '0x02100000',
    lastSyncedAt: new Date(0).toISOString(),
    repairNotes: '',
    historyCount: 0,
    history: [],
    sessionCount: 0,
    passedCount: 0,
    failedCount: 0,
    lastSessionStatus: 'idle',
    activeSessionLogFile: '',
    sessionLogFiles: [],
    ...overrides,
  };
}

describe('DFU_PORT_SPECS hardware accuracy (Apple HT120694 / HT108900)', () => {
  it('places MacBook Air M4/M5 DFU port on the front-left USB-C port with warning', () => {
    const spec = DFU_PORT_SPECS.find((s) => s.id === 'mba-m4-m5');
    expect(spec).toBeDefined();
    expect(spec?.aNumbers).toEqual(expect.arrayContaining(['A3240', 'A3241']));
    expect(spec?.dfuPortLocation.toLowerCase()).toContain('front');
    expect(spec?.warningNote).toBeTruthy();

    const usbPorts = spec!.ports.filter((p) => p.kind === 'usb-c');
    expect(usbPorts).toHaveLength(2);
    expect(usbPorts[0].isDfu).toBe(false);
    expect(usbPorts[1].isDfu).toBe(true);
  });

  it('models M1 MacBook Air with NO MagSafe 3 and rear-left DFU port', () => {
    const spec = DFU_PORT_SPECS.find((s) => s.id === 'mba-m1');
    expect(spec).toBeDefined();
    expect(spec?.aNumbers).toContain('A2337');
    expect(spec?.ports.some((p) => p.kind === 'magsafe')).toBe(false);
    expect(spec?.ports[0].isDfu).toBe(true);
    expect(spec?.ports[1].isDfu).toBe(false);
  });

  it('places 14-inch Base M4/M5 MacBook Pro DFU port on the front-left port with quirk warning', () => {
    const spec = DFU_PORT_SPECS.find((s) => s.id === 'mbp-14-m4-m5-base');
    expect(spec).toBeDefined();
    expect(spec?.models).toContain('Mac16,1');
    expect(spec?.aNumbers).toContain('A3112');
    expect(spec?.warningNote?.toLowerCase()).toContain('rear port');

    const usbPorts = spec!.ports.filter((p) => p.kind === 'usb-c');
    expect(usbPorts).toHaveLength(2);
    expect(usbPorts[0].isDfu).toBe(false);
    expect(usbPorts[1].isDfu).toBe(true);
  });

  it('places Mac Studio DFU port on the rightmost rear Thunderbolt port adjacent to 10GbE', () => {
    const spec = DFU_PORT_SPECS.find((s) => s.id === 'mac-studio');
    expect(spec).toBeDefined();
    expect(spec?.models).toContain('Mac15,14');
    expect(spec?.models).toContain('Mac16,9');

    const ports = spec!.ports;
    expect(ports[0].kind).toBe('power');
    expect(ports[ports.length - 1].kind).toBe('ethernet');
    const dfuIdx = ports.findIndex((p) => p.isDfu);
    expect(dfuIdx).toBe(ports.length - 2);
  });

  it('places iMac 24-inch DFU port on the rightmost USB-C port adjacent to Mag Power', () => {
    const spec = DFU_PORT_SPECS.find((s) => s.id === 'imac-24-as');
    expect(spec).toBeDefined();
    const ports = spec!.ports;
    expect(ports[ports.length - 1].kind).toBe('power');
    const dfuIdx = ports.findIndex((p) => p.isDfu);
    expect(dfuIdx).toBe(ports.length - 2);
  });

  it('includes Intel T2 Air, Mini, iMac, MacBook Pro, and Mac Pro Tower & Rack models', () => {
    const requiredIds = [
      'mba-t2',
      'mbp-t2',
      'mac-mini-t2',
      'imac-t2',
      'mac-pro-tower',
      'mac-pro-rack',
    ];
    for (const id of requiredIds) {
      const spec = DFU_PORT_SPECS.find((s) => s.id === id);
      expect(spec, `missing spec ${id}`).toBeDefined();
      expect(spec?.dfuCableNote).toBeTruthy();
      expect(spec?.uartCableNote).toBeTruthy();
      expect(spec?.ports.some((p) => p.isDfu)).toBe(true);
    }

    const tower = DFU_PORT_SPECS.find((s) => s.id === 'mac-pro-tower')!;
    const rack = DFU_PORT_SPECS.find((s) => s.id === 'mac-pro-rack')!;
    expect(tower.dfuPortLocation.toLowerCase()).toContain('farthest');
    expect(rack.dfuPortLocation.toLowerCase()).toContain('closest');
  });
});

describe('buildFallbackWorkflowProfile (Intel T2 vs Apple Silicon vs iOS)', () => {
  it('configures Intel T2 to require ibridge and block VDM DFU, Recovery, 1.2V UART, and idevicesyslog', () => {
    const t2Device = makeStubDevice({
      productType: 'iBridge2,14',
      modelName: 'Apple T2 Security Chip (MacBook Pro 16" 2019)',
      chipId: '0x8012',
      architecture: 'ibridge_t2',
      requiredFirmwareKind: 'ibridge',
    });

    const profile = buildFallbackWorkflowProfile(t2Device, true);
    expect(profile.profileId).toBe('intel_t2');
    expect(profile.requiredFirmwareKind).toBe('ibridge');
    expect(profile.supportedCommands).toEqual({
      enterDfuVdm: false,
      enterRecovery: false,
      restart: true,
      revive: true,
      restore: true,
      uart1v2Serial: false,
      idevicesyslog: false,
    });
    expect(profile.blockedCommandReasons.enterDfuVdm).toBeTruthy();
    expect(profile.blockedCommandReasons.enterRecovery).toBeTruthy();
    expect(profile.blockedCommandReasons.uart1v2Serial).toBeTruthy();
    expect(profile.blockedCommandReasons.idevicesyslog).toBeTruthy();
    expect(profile.stages).toHaveLength(6);
    expect(profile.stages.map((s) => s.id)).toEqual([
      'dfu_tss',
      'recovery_iboot',
      'nand_sep_macefi',
      'bridgeos_asr',
      'se_macefi_fw',
      'seal_ready',
    ]);
    expect(profile.stages.map((s) => s.key)).toEqual([
      'securerom',
      'ibec',
      'sep',
      'filesystem',
      'ibss',
      'seal',
    ]);
    expect(profile.requiredHostDiskGb).toBe(4);
    expect(profile.tssRequestCount).toBe(2);
    expect(profile.supportsAttestation).toBe(false);
    expect(profile.estimatedReviveLabel).toBeTruthy();
    expect(profile.estimatedRestoreLabel).toBeTruthy();
    expect(profile.payloadSummary?.toLowerCase()).toContain('bridgeos');
  });

  it('configures Apple Silicon to require universal_mac, block Recovery/syslog, and gate VDM/UART on host architecture', () => {
    const asDevice = makeStubDevice({
      productType: 'Mac16,5',
      modelName: 'MacBook Pro 16" (M4 Max, 2024)',
      chipId: '0x6041',
      architecture: 'apple_silicon',
      requiredFirmwareKind: 'universal_mac',
    });

    const onAppleSiliconHost = buildFallbackWorkflowProfile(asDevice, true);
    expect(onAppleSiliconHost.profileId).toBe('apple_silicon');
    expect(onAppleSiliconHost.requiredFirmwareKind).toBe('universal_mac');
    expect(onAppleSiliconHost.hostIsAppleSilicon).toBe(true);
    expect(onAppleSiliconHost.supportedCommands).toEqual({
      enterDfuVdm: true,
      enterRecovery: false,
      restart: true,
      revive: true,
      restore: true,
      uart1v2Serial: true,
      idevicesyslog: false,
    });
    expect(onAppleSiliconHost.blockedCommandReasons.enterRecovery).toBeTruthy();
    expect(onAppleSiliconHost.blockedCommandReasons.idevicesyslog).toBeTruthy();
    expect(onAppleSiliconHost.blockedCommandReasons.enterDfuVdm).toBeUndefined();
    expect(onAppleSiliconHost.blockedCommandReasons.uart1v2Serial).toBeUndefined();
    expect(onAppleSiliconHost.stages).toHaveLength(7);
    expect(onAppleSiliconHost.stages.map((s) => s.id)).toEqual([
      'dfu_dual_tss',
      'mboot_ibec_chain',
      'nand_sep_coproc',
      'macos_apfs_asr',
      'cryptex_localpolicy',
      'recoveryos_attest',
      'seal_setup',
    ]);
    expect(onAppleSiliconHost.stages.map((s) => s.key)).toEqual([
      'securerom',
      'ibec',
      'sep',
      'filesystem',
      'cryptex',
      'recoveryos',
      'seal',
    ]);
    expect(onAppleSiliconHost.requiredHostDiskGb).toBe(35);
    expect(onAppleSiliconHost.tssRequestCount).toBe(6);
    expect(onAppleSiliconHost.supportsAttestation).toBe(true);
    expect(onAppleSiliconHost.estimatedReviveLabel).toBeTruthy();
    expect(onAppleSiliconHost.estimatedRestoreLabel).toBeTruthy();
    expect(onAppleSiliconHost.payloadSummary?.toLowerCase()).toContain('universalmac');

    const onIntelHost = buildFallbackWorkflowProfile(asDevice, false);
    expect(onIntelHost.profileId).toBe('apple_silicon');
    expect(onIntelHost.hostIsAppleSilicon).toBe(false);
    expect(onIntelHost.supportedCommands).toEqual({
      enterDfuVdm: false,
      enterRecovery: false,
      restart: true,
      revive: true,
      restore: true,
      uart1v2Serial: false,
      idevicesyslog: false,
    });
    expect(onIntelHost.blockedCommandReasons.enterDfuVdm).toBeTruthy();
    expect(onIntelHost.blockedCommandReasons.uart1v2Serial).toBeTruthy();
  });

  it('attaches accurate workflowProfile fixtures to both Apple Silicon M4 Max and Intel T2 preview devices', () => {
    const preview = createPreviewData(1_700_000_000_000);
    expect(preview.devices).toHaveLength(2);
    expect(preview.devices[0].productType).toBe('Mac16,5');
    expect(preview.devices[0].boardConfig).toBe('j616cap');
    expect(preview.devices[0].boardModelLabel).toBeTruthy();
    expect(preview.devices[0].workflowProfile?.profileId).toBe('apple_silicon');
    expect(preview.devices[0].workflowProfile?.requiredFirmwareKind).toBe('universal_mac');
    expect(preview.devices[0].workflowProfile?.stages).toHaveLength(7);

    expect(preview.devices[1].productType).toBe('iBridge2,14');
    expect(preview.devices[1].boardConfig).toBe('j140aap');
    expect(preview.devices[1].boardModelLabel).toBeTruthy();
    expect(preview.devices[1].workflowProfile?.profileId).toBe('intel_t2');
    expect(preview.devices[1].workflowProfile?.requiredFirmwareKind).toBe('ibridge');
    expect(preview.devices[1].workflowProfile?.stages).toHaveLength(6);
  });
});

describe('decodeDfuErrorLocally', () => {
  it('never false-matches percentages, timestamps, single letters, or bare POSIX -9', () => {
    expect(
      decodeDfuErrorLocally('Restoring 9% 14% 21% 53% 75% 100% at 14:21:53')
    ).toBeNull();
    expect(decodeDfuErrorLocally('child worker terminated with signal -9')).toBeNull();
    expect(decodeDfuErrorLocally('a')).toBeNull();
    expect(decodeDfuErrorLocally('e')).toBeNull();
  });

  it('matches Apple DFU error codes accurately and populates matchedLine', () => {
    const cases: Array<{ input: string; expectedCode: string; expectedLine: string }> = [
      {
        input: '2025-03-01 12:00:01 info starting\nAMRestoreErrorDomain error 4047 - failed to seal',
        expectedCode: '4047',
        expectedLine: 'AMRestoreErrorDomain error 4047 - failed to seal',
      },
      {
        input: 'cfgutil: error 4010 while handshaking',
        expectedCode: '4010',
        expectedLine: 'cfgutil: error 4010 while handshaking',
      },
      {
        input: 'Restore failed with error 78 on APFS preboot',
        expectedCode: '78',
        expectedLine: 'Restore failed with error 78 on APFS preboot',
      },
      {
        input: 'AMRestoreErrorDomain error 10: host macOS update required',
        expectedCode: '10',
        expectedLine: 'AMRestoreErrorDomain error 10: host macOS update required',
      },
      {
        input: 'Operation stopped: error 4013',
        expectedCode: '4013',
        expectedLine: 'Operation stopped: error 4013',
      },
      {
        input: 'AMRestoreErrorDomain error 9 - USB write timeout',
        expectedCode: '9',
        expectedLine: 'AMRestoreErrorDomain error 9 - USB write timeout',
      },
      {
        input: 'AMRestoreErrorDomain error -9 - Apple signed negative code',
        expectedCode: '9',
        expectedLine: 'AMRestoreErrorDomain error -9 - Apple signed negative code',
      },
    ];

    for (const c of cases) {
      const diag = decodeDfuErrorLocally(c.input);
      expect(diag, `expected match for ${c.input}`).not.toBeNull();
      expect(diag?.code).toBe(c.expectedCode);
      expect(diag?.matchedLine).toBe(c.expectedLine);
    }
  });
});

describe('inferFirmwareKind', () => {
  it('classifies iBridge, UniversalMac, iOS, and other archives accurately', () => {
    expect(inferFirmwareKind('iBridge2,1_9.3_22P3051_Restore.ipsw')).toBe('ibridge');
    expect(inferFirmwareKind('', 'iBridge2,14')).toBe('ibridge');
    expect(inferFirmwareKind('UniversalMac_15.3.2_24D81_Restore.ipsw')).toBe('universal_mac');
    expect(inferFirmwareKind('', 'Mac16,12')).toBe('universal_mac');
    expect(inferFirmwareKind('iPhone16,2_18.2_Restore.ipsw')).toBe('ios');
    expect(inferFirmwareKind('iPad14,5_18.2_Restore.ipsw')).toBe('ios');
    expect(inferFirmwareKind('custom_archive.ipsw')).toBe('other');
  });
});

describe('compareSemver', () => {
  it('orders major/minor/patch, v-prefixes, and pre-release versions per SemVer 2.0.0', () => {
    expect(compareSemver('2.8.0', '2.9.0')).toBeLessThan(0);
    expect(compareSemver('2.9.0', '2.8.0')).toBeGreaterThan(0);
    expect(compareSemver('2.1.0-rc.1', '2.1.0')).toBeLessThan(0);
    expect(compareSemver('2.1.0', '2.1.0-rc.1')).toBeGreaterThan(0);
    expect(compareSemver('2.1.0-alpha.1', '2.1.0-beta.1')).toBeLessThan(0);
    expect(compareSemver('v2.8.0', '2.8.0')).toBe(0);
  });
});

describe('decodeCheckpointLocally (AMPDevicesAgent checkpoints)', () => {
  it('decodes key Apple restore checkpoints case-insensitively and returns hardware mapping', () => {
    expect(APPLE_CHECKPOINT_CATALOG.length).toBeGreaterThanOrEqual(10);

    const nand = decodeCheckpointLocally('0x60e');
    expect(nand).not.toBeNull();
    expect(nand?.id).toBe('0x60E');
    expect(nand?.hardwareComponent.toLowerCase()).toContain('nand');

    const fs = decodeCheckpointLocally('checkpoint 0x666 failed during ASR');
    expect(fs).not.toBeNull();
    expect(fs?.id).toBe('0x666');

    const ibss = decodeCheckpointLocally('0x1318');
    expect(ibss).not.toBeNull();
    expect(ibss?.id).toBe('0x1318');

    const cryptex = decodeCheckpointLocally('0x6A6');
    expect(cryptex).not.toBeNull();
    expect(cryptex?.id).toBe('0x6A6');

    expect(decodeCheckpointLocally('no checkpoint here')).toBeNull();
  });
});

describe('getUsbPidLabel', () => {
  it('returns clear USB PID labels for DFU, Recovery, RestoreOS, and Normal modes', () => {
    expect(getUsbPidLabel('DFU')).toContain('0x1227');
    expect(getUsbPidLabel('Recovery')).toContain('0x1281');
    expect(getUsbPidLabel('RestoreOS')).toContain('0x1282');
    expect(getUsbPidLabel('Normal', '0x1905')).toContain('0x1905');
  });
});
