export function sunPosition(date: Date, latitude: number, longitude: number) {
  const radians = Math.PI / 180;
  const start = Date.UTC(date.getUTCFullYear(), 0, 0);
  const day = Math.floor((date.getTime() - start) / 86400000);
  const hour = date.getUTCHours() + date.getUTCMinutes() / 60;
  const yearAngle = (2 * Math.PI / 365) * (day - 1 + (hour - 12) / 24);
  const declination = 0.006918 - 0.399912 * Math.cos(yearAngle) + 0.070257 * Math.sin(yearAngle)
    - 0.006758 * Math.cos(2 * yearAngle) + 0.000907 * Math.sin(2 * yearAngle)
    - 0.002697 * Math.cos(3 * yearAngle) + 0.00148 * Math.sin(3 * yearAngle);
  const equationOfTime = 229.18 * (0.000075 + 0.001868 * Math.cos(yearAngle)
    - 0.032077 * Math.sin(yearAngle) - 0.014615 * Math.cos(2 * yearAngle)
    - 0.040849 * Math.sin(2 * yearAngle));
  const hourAngle = ((hour * 60 + equationOfTime + 4 * longitude) / 4 - 180) * radians;
  const lat = latitude * radians;
  const east = -Math.cos(declination) * Math.sin(hourAngle);
  const north = Math.cos(lat) * Math.sin(declination)
    - Math.sin(lat) * Math.cos(declination) * Math.cos(hourAngle);
  const up = Math.sin(lat) * Math.sin(declination)
    + Math.cos(lat) * Math.cos(declination) * Math.cos(hourAngle);
  return { east, north, up };
}
