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
FLASH_PATH=${2:-$MCU}
if [ "$MCU" == "" ]; then
	echo "ERROR: Please specify a device to flash"
	exit 1
fi
pushd "${KLIPPER_DIR}" || exit
service klipper stop
dfuDevicesPreFlash=$(lsusb | grep -c "0483:df11")

if [ -h "$FLASH_PATH" ]; then
    echo "Flashing $MCU at $FLASH_PATH"
    flash_device "$FLASH_PATH"
    flashResult=$?
else
  echo "$MCU does not seems to be connected, at least it was not found at $FLASH_PATH"
  service klipper start
  exit 1;
fi
sleep 5

retVal=1

if [ -h "$MCU" ]; then
	retVal=$flashResult
else
	dfuDevicesPostFlash=$(lsusb | grep -c "0483:df11")
	if [ "$dfuDevicesPreFlash" -eq 0 ] && [ "$dfuDevicesPostFlash" -eq 1 ]; then
		echo "Seems like flashing failed, but the device is still in DFU mode. Attempting to recover."
		flash_device 0483:df11
		flashResult=$?
		sleep 5
		if [ -h "$MCU" ]; then
			retVal=$flashResult
		fi
	fi
fi
if [ $retVal -eq 0 ]; then
	echo "Flashing successful."
else
	if [ -h "$MCU" ]; then
		echo "The device is there, but there is no sign that the firmware was written."
	fi
	echo "Flashing failed."
fi
chown "${RATOS_USERNAME}":"${RATOS_USERGROUP}" -R "${KLIPPER_DIR}"
service klipper start
popd || exit $retVal
exit $retVal