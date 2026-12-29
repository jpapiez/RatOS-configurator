#!/usr/bin/env bash
if [ "$EUID" -ne 0 ]
  then echo "ERROR: Please run as root"
  exit 1
fi

SCRIPT_DIR=$( cd -- "$( dirname -- "${BASH_SOURCE[0]}" )" &> /dev/null && pwd )
# shellcheck source=./src/scripts/common.sh
source "$SCRIPT_DIR/common.sh"

# Success only if the firmware was written. dfu-util prints this line after the
# last block. It often ends with an error after that, while leaving DFU mode.
flash_device() {
	local log res
	log=$(mktemp)
	make flash FLASH_DEVICE="$1" | tee "$log"
	res=${PIPESTATUS[0]}
	if [ "$res" -ne 0 ] && grep -q "File downloaded successfully" "$log"; then
		res=0
	fi
	rm -f "$log"
	return "$res"
}

MCU=$1
if [ "$MCU" == "" ]; then
	echo "ERROR: Please specify a device to flash"
	exit 1
fi
pushd "${KLIPPER_DIR}" || exit
service klipper stop
echo "Flashing DFU device"
flash_device 0483:df11
flashResult=$?
chown "${RATOS_USERNAME}":"${RATOS_USERGROUP}" -R "${KLIPPER_DIR}"
sleep 5
if [ -h "$MCU" ] && [ "$flashResult" -eq 0 ]; then
    echo "Flashing Successful!"
else
    echo "Flashing failed :("
    if [ -h "$MCU" ]; then
        echo "The device is there, but there is no sign that the firmware was written."
    fi
    service klipper start
    popd || exit
    exit 1
fi
service klipper start
popd || exit
