import { renderMoment } from "file:///D:/DSH_workspace/my-plugins/dsh-yuki-moment/src/moment.mjs";
const dir = "D:/DSH_workspace/my-plugins/dsh-yuki-moment/corpus";
for (const t of ["05:30", "09:10", "13:00", "16:40", "19:20", "23:50"]) {
  const now = new Date("2026-10-02T" + t + ":00+08:00");
  console.log(t, "|", renderMoment(dir, now).replace(/\n/g, " ／ "));
}
