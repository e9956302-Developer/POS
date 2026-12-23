// Shared report-period resolution. Calendar boundaries are always
// Asia/Karachi, regardless of the server timezone (F14).
export function karachiDateParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(now);
  const get = (type) => Number(parts.find((part) => part.type === type)?.value);
  return { year: get("year"), month: get("month") - 1, day: get("day") };
}
export function karachiTodayString(now = new Date()) {
  const { year, month, day } = karachiDateParts(now);
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
export function formatLocalDate(d) {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
const MONTHS=["January","February","March","April","May","June","July","August","September","October","November","December"];
export function resolvePeriod(period = "this_month", customStart, customEnd, now = new Date()) {
  const { year, month } = karachiDateParts(now);
  const labelFor=(y,m)=>`${MONTHS[m]} ${y}`;
  if (period === "custom") {
    const s = customStart || formatLocalDate(new Date(Date.UTC(year, month, 1)));
    const e = customEnd || karachiTodayString(now);
    return { key:"custom", label:`Custom Period (${s} to ${e})`, startDate:s, endDate:e };
  }
  if (period === "last_month") {
    const start=new Date(Date.UTC(year,month-1,1)), end=new Date(Date.UTC(year,month,0));
    return {key:"last_month",label:labelFor(start.getUTCFullYear(),start.getUTCMonth()),startDate:formatLocalDate(start),endDate:formatLocalDate(end)};
  }
  if (period === "this_quarter" || period === "last_quarter") {
    let qIndex=Math.floor(month/3)-(period==="last_quarter"?1:0), qYear=year;
    if(qIndex<0){qIndex=3;qYear-=1;}
    const start=new Date(Date.UTC(qYear,qIndex*3,1)), end=new Date(Date.UTC(qYear,qIndex*3+3,0));
    return {key:period,label:`Q${qIndex+1} ${qYear} (${MONTHS[start.getUTCMonth()].slice(0,3)} - ${MONTHS[end.getUTCMonth()].slice(0,3)})`,startDate:formatLocalDate(start),endDate:formatLocalDate(end)};
  }
  if (period === "this_year") return {key:"this_year",label:`Full Year ${year}`,startDate:`${year}-01-01`,endDate:`${year}-12-31`};
  const start=new Date(Date.UTC(year,month,1)), end=new Date(Date.UTC(year,month+1,0));
  return {key:"this_month",label:labelFor(year,month),startDate:formatLocalDate(start),endDate:formatLocalDate(end)};
}
