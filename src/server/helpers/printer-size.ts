import { PrinterConfiguration } from '@/zods/printer-configuration';

/**
 * The key of the printer's size that matches the configuration's volume, which names its size file
 * (RatOS/printers/<printer>/<key>.cfg). Sizes are saved as their volume, so a key is found by comparing all three
 * axes: the Trident's "300" (300 x 300 x 250) and "300-cube" (300 x 300 x 280) share an X. A volume that matches no
 * size falls back to `fallback`, as the templates did before sizes could share an X.
 */
export const printerSizeKey = (config: PrinterConfiguration, fallback: string = `${config.size.x}`): string => {
	const match = Object.entries(config.printer.sizes).find(
		([, size]) => size.x === config.size.x && size.y === config.size.y && size.z === config.size.z,
	);
	return match?.[0] ?? fallback;
};

/** Printers folded into another printer's sizes. Saved settings that name them load as that printer and size. */
export const LEGACY_PRINTERS: Record<string, { printer: string; size: string }> = {
	// The LDO Trident kit's 300 mm build (280 mm Z) is now the Trident's "300 Cube" size.
	'ldo-voron-trident': { printer: 'voron-trident', size: '300-cube' },
};

export const migrateLegacyPrinter = <T extends { printer?: string | null; size?: unknown } | null | undefined>(
	config: T,
): T => {
	const legacy = config?.printer == null ? undefined : LEGACY_PRINTERS[config.printer];
	// A saved volume (300 x 300 x 280) already selects the size; only settings without one get the size's key.
	return legacy == null || config == null
		? config
		: { ...config, printer: legacy.printer, size: config.size ?? legacy.size };
};
