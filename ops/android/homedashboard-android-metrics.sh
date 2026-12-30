#!/system/bin/sh
# Magisk service.d exporter for an Android host. Use a private curl config for LAN uploads.
# Only aggregate counters are written to shared storage. Nothing is read back from it.
export PATH=/system/bin:/system/xbin

upload=/data/adb/home-dashboard-metrics.curl
io_file=/proc/diskstats
# Some Android kernels leave block counters disabled. Sum per-UID foreground
# and background storage bytes instead, excluding logical character I/O.
if ! awk '$3=="sda" && ($6>0 || $10>0) { active=1 } END { exit !active }' /proc/diskstats &&
   [ -r /proc/uid_io/stats ]; then
  io_file=/proc/uid_io/stats
fi
back_sensor=
for zone in /sys/class/thermal/thermal_zone*/type; do
  if read -r name < "$zone" && [ "$name" = back_temp ]; then
    back_sensor="${zone%/*}/temp"
    break
  fi
done

counters() {
  awk '
    FILENAME == "/proc/uptime" { uptime=$1 }
    $1 == "cpu" { for (i=2;i<=9;i++) total+=$i; idle=$5+$6 }
    $3 == "sda" { rd=$6*512; wr=$10*512 }
    FILENAME == "/proc/uid_io/stats" && NF>=9 { rd+=$4+$8; wr+=$5+$9 }
    $1 ~ /^(wlan0|rmnet_data[0-9]+):$/ { rx+=$2; tx+=$10 }
    $1 == "MemTotal:" { ram=$2 }
    $1 == "MemAvailable:" { avail=$2 }
    END {
      if (total && uptime && ram && avail && rd!="" && wr!="")
        printf "%.2f %.0f %.0f %.0f %.0f %.0f %.0f %.0f %.0f\n", uptime,total,idle,rd,wr,rx,tx,ram,avail
    }' /proc/uptime /proc/stat "$io_file" /proc/net/dev /proc/meminfo
}

sample() {
  # BusyBox wraps long device paths unless -P keeps each filesystem on one line.
  storage=$(df -Pk /data | awk 'NR==2 { print $2,$3,$4 }')
  battery=/sys/class/power_supply/battery
  read -r level < "$battery/capacity" || return 1
  read -r status < "$battery/status" || return 1
  read -r temp < "$battery/temp" || return 1
  skin=
  back=
  if [ -r "$back_sensor" ]; then
    read -r back < "$back_sensor"
  else
    skin=$(dumpsys -t 3 thermalservice | awk '
      /^Current temperatures from HAL:/ { active=1; next }
      active && /^[^[:space:]]/ { active=0 }
      active && /mType=3,/ && /mName=VIRTUAL-SKIN,/ {
        sub(/^.*mValue=/,""); sub(/,.*/,""); print; active=0
      }')
  fi
  awk -v now="$(date +%s)" -v before="$previous" -v after="$current" -v disk="$storage" \
    -v level="$level" -v status="$status" -v temp="$temp" -v skin="$skin" -v back="$back" '
    function rate(i, scale, delta) { delta=b[i]-a[i]; return delta<0 ? 0 : delta*scale/dt }
    BEGIN {
      if (split(before,a)!=9 || split(after,b)!=9 || split(disk,d)!=3) exit 1
      dt=b[1]-a[1]; ticks=b[2]-a[2]
      if (dt<=0 || ticks<=0 || d[1]<=0 || status !~ /^[A-Za-z ]+$/) exit 1
      cpu=100*(1-(b[3]-a[3])/ticks)
      printf "{\"time\":%d,\"uptime\":%d,\"cpu\":%.1f,",now,b[1],(cpu<0?0:cpu>100?100:cpu)
      printf "\"ramKiB\":%.0f,\"availableKiB\":%.0f,",b[8],b[9]
      printf "\"dataKiB\":%.0f,\"usedKiB\":%.0f,\"freeKiB\":%.0f,",d[1],d[2],d[3]
      printf "\"read\":%.0f,\"write\":%.0f,\"rx\":%.0f,\"tx\":%.0f,",rate(4,1),rate(5,1),rate(6,1),rate(7,1)
      if (back ~ /^-?[0-9]+$/ && back != 0) printf "\"backC\":%.1f,",back/1000
      if (skin ~ /^-?[0-9]+([.][0-9]+)?$/) printf "\"skin\":%.1f,",skin
      printf "\"battery\":%d,\"batteryC\":%.1f,\"status\":\"%s\"}\n",level,temp/10,status
    }'
}

collect() {
  out=/sdcard/Download/monitor-android.json
  previous=$(counters)
  sleep 1
  while :; do
    current=$(counters)
    if [ -f "$upload" ]; then
      if payload=$(sample); then
        printf '%s' "$payload" | curl -q -fsS --noproxy '*' --connect-timeout 3 --max-time 5 \
          --config "$upload" -H 'Content-Type: text/plain' --data-binary @- -o /dev/null
      fi
    elif [ -d /sdcard/Download ] && payload=$(sample); then
      # A constant length avoids transient short reads on the guest shared mount.
      tmp=$(mktemp /sdcard/Download/.hd-android.XXXXXXXX) &&
        printf '%-511s\n' "$payload" > "$tmp" && mv -f "$tmp" "$out"
    fi
    previous=$current
    sleep 10
  done
}

if [ "$1" = "--test" ]; then
  previous=$(counters)
  sleep 1
  current=$(counters)
  sample
else
  # A lock on the private script prevents duplicate collectors.
  (flock -n 9 && collect) 9<"$0" </dev/null >/dev/null 2>&1 &
fi
