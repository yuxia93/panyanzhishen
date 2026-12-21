/**
 * Canvas 2D 海报绘制与相册保存工具
 * 1. 一键生成本周 / 本月攀岩记录表格图
 * 2. 一键生成岩友信息卡
 * 整体采用清新薄荷青 + 晴空蓝 + 纯白配色（无黑色背景）
 */
const storage = require('./storage');

const WEEK_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function getPixelRatio() {
  try {
    const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    return Math.min(Math.max(info.pixelRatio || 2, 1.5), 2);
  } catch (e) {
    return 2;
  }
}

function drawRoundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function fillRoundRect(ctx, x, y, w, h, r, fillStyle) {
  drawRoundRect(ctx, x, y, w, h, r);
  ctx.fillStyle = fillStyle;
  ctx.fill();
}

function strokeRoundRect(ctx, x, y, w, h, r, strokeStyle, lineWidth = 1) {
  drawRoundRect(ctx, x, y, w, h, r);
  ctx.strokeStyle = strokeStyle;
  ctx.lineWidth = lineWidth;
  ctx.stroke();
}

function parseDateStr(dateStr) {
  const parts = String(dateStr || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) {
    return new Date();
  }
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function formatShortDate(dateStr) {
  const parts = String(dateStr || '').split('-');
  if (parts.length !== 3) return dateStr;
  return `${parts[1]}-${parts[2]}`;
}

function truncateText(ctx, text, maxWidth) {
  const str = String(text || '');
  if (!str) return '';
  if (ctx.measureText(str).width <= maxWidth) return str;
  let out = str;
  while (out.length > 1 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

function wrapTextLines(ctx, text, maxWidth, maxLines = 2) {
  const str = String(text || '').trim();
  if (!str) return [];
  const lines = [];
  let current = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '\n') {
      lines.push(current);
      current = '';
      if (lines.length >= maxLines) break;
      continue;
    }
    if (ctx.measureText(current + ch).width > maxWidth && current) {
      lines.push(current);
      current = ch;
      if (lines.length >= maxLines - 1) {
        const rest = str.slice(i);
        lines.push(truncateText(ctx, rest, maxWidth));
        return lines;
      }
    } else {
      current += ch;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

function formatHangShortGrip(grip) {
  const clean = String(grip || '').replace(/\s*\([^)]*\)\s*/g, '').trim();
  return clean || String(grip || '指力悬挂').trim();
}

function summarizeLogsForDates(dateList, logsMap, plansMap = {}, includeEmptyDays = false, hangTests = []) {
  const rows = [];
  const gymFreq = {};
  const planGymFreq = {};
  const hangMap = {};
  (Array.isArray(hangTests) ? hangTests : []).forEach((t) => {
    if (!t || !t.date) return;
    if (!hangMap[t.date]) hangMap[t.date] = [];
    hangMap[t.date].push({
      grip: formatHangShortGrip(t.grip),
      load: (t.load || '自重').trim(),
      durationSec: Number(t.durationSec) || 0
    });
  });

  let climbDays = 0;
  let planDays = 0;
  let totalRoutes = 0;
  let flashCount = 0;
  let sendCount = 0;
  let hangCount = 0;

  dateList.forEach((ds) => {
    const d = parseDateStr(ds);
    const weekLabel = WEEK_NAMES[d.getDay()];
    const dayLogs = (logsMap && logsMap[ds]) || [];
    const dayPlans = (plansMap && plansMap[ds]) || [];
    const dayHangs = hangMap[ds] || [];

    if (dayLogs.length === 0 && dayPlans.length === 0 && dayHangs.length === 0) {
      if (includeEmptyDays) {
        rows.push({
          dateStr: ds,
          shortDate: formatShortDate(ds),
          weekLabel,
          rowType: 'empty', // empty | log | plan | both | hang
          isEmpty: true,
          gym: '休息恢复',
          plans: [],
          routes: [],
          hangTests: [],
          routeCount: 0,
          notes: ''
        });
      }
      return;
    }

    if (dayLogs.length > 0) climbDays += 1;
    if (dayPlans.length > 0) planDays += 1;
    hangCount += dayHangs.length;

    const logGyms = [];
    const planGyms = [];
    const routes = [];
    const noteParts = [];
    const planItems = [];
    let hasSecretLog = false;
    let hasSecretPlan = false;

    dayLogs.forEach((session) => {
      if (session.isSecret) hasSecretLog = true;
      const g = (session.gym || '').trim();
      if (g) {
        if (!logGyms.includes(g)) logGyms.push(g);
        gymFreq[g] = (gymFreq[g] || 0) + 1;
      }
      (session.routes || []).forEach((rt) => {
        routes.push(rt);
        totalRoutes += 1;
        if (rt.status === '闪攀') flashCount += 1;
        else if (rt.status === '完攀') sendCount += 1;
      });
      if (session.notes) {
        noteParts.push(session.notes);
      }
    });

    dayPlans.forEach((p) => {
      if (p.isSecret) hasSecretPlan = true;
      const g = (p.gym || '').trim() || '待定岩馆';
      if (!planGyms.includes(g)) planGyms.push(g);
      if (g !== '待定岩馆') {
        planGymFreq[g] = (planGymFreq[g] || 0) + 1;
      }
      planItems.push({
        gym: g,
        timeSlot: (p.timeSlot || '').trim() || '时间待定',
        goal: (p.goal || '').trim(),
        isSecret: Boolean(p.isSecret)
      });
    });

    let rowType = 'log';
    if (dayLogs.length > 0 && dayPlans.length > 0) rowType = 'both';
    else if (dayLogs.length > 0) rowType = 'log';
    else if (dayPlans.length > 0) rowType = 'plan';
    else rowType = 'hang';

    const combinedGyms = [...logGyms];
    planGyms.forEach((pg) => {
      const tag = rowType === 'both' ? `计划:${pg}` : pg;
      if (!combinedGyms.includes(pg) && !combinedGyms.includes(tag)) {
        combinedGyms.push(tag);
      }
    });

    rows.push({
      dateStr: ds,
      shortDate: formatShortDate(ds),
      weekLabel,
      rowType,
      isEmpty: false,
      gym: rowType === 'hang' ? '指力训练' : (combinedGyms.join(' / ') || '未命名岩馆'),
      plans: planItems,
      routes,
      hangTests: dayHangs,
      routeCount: routes.length,
      notes: noteParts.join('；'),
      hasSecretLog,
      hasSecretPlan
    });
  });

  const pickTop = (freqMap) => {
    let best = '--';
    let maxF = 0;
    Object.keys(freqMap).forEach((g) => {
      if (freqMap[g] > maxF) {
        maxF = freqMap[g];
        best = g;
      }
    });
    return best;
  };

  let topGym = pickTop(gymFreq);
  if (topGym === '--') topGym = pickTop(planGymFreq);

  return {
    rows,
    stats: {
      climbDays,
      planDays,
      totalRoutes,
      flashCount,
      sendCount,
      hangCount,
      topGym
    }
  };
}

/**
 * 构建选中日期所在周（周一至周日）的攀岩记录、计划与指力测验表格数据
 */
function buildWeekTableData(selectedDate, logsMap, plansMap = {}, hangTests = []) {
  const base = parseDateStr(selectedDate);
  const offsetToMon = (base.getDay() + 6) % 7;
  const monday = new Date(base.getFullYear(), base.getMonth(), base.getDate() - offsetToMon);

  const dateList = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    dateList.push(storage.formatDate(d));
  }

  const { rows, stats } = summarizeLogsForDates(dateList, logsMap, plansMap, true, hangTests);
  return {
    mode: 'week',
    title: '本周攀岩记录',
    rangeText: `${dateList[0]} ~ ${dateList[6]}`,
    rows,
    stats
  };
}

/**
 * 构建指定年月的攀岩记录、计划与指力测验表格数据
 */
function buildMonthTableData(year, month, logsMap, plansMap = {}, hangTests = []) {
  const daysInMonth = new Date(year, month, 0).getDate();
  const dateList = [];
  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(year, month - 1, day);
    dateList.push(storage.formatDate(d));
  }

  const { rows, stats } = summarizeLogsForDates(dateList, logsMap, plansMap, false, hangTests);
  return {
    mode: 'month',
    title: `${year}年${month}月 攀岩记录`,
    rangeText: `${dateList[0]} ~ ${dateList[dateList.length - 1]}`,
    rows,
    stats
  };
}

/**
 * 预计算表格图总高度与各行布局，确保内容不裁切
 */
function layoutClimbingTable(tableData) {
  const W = 750;
  const pad = 32;
  const headerH = 210;
  const kpiH = 126;
  const tableHeadH = 58;
  const footerH = 76;

  // 4 列宽：日期(112) | 岩馆(146) | 线路 / 计划详情(288) | 统计 / 备注(140)
  const cols = [112, 146, 288, 140];
  const rowLayouts = [];

  if (tableData.rows.length === 0) {
    rowLayouts.push({ isEmptyPlaceholder: true, height: 150 });
  } else {
    tableData.rows.forEach((row) => {
      if (row.isEmpty) {
        rowLayouts.push({ row, height: 64, shownCount: 0, extraCount: 0, shownHangs: 0, extraHangs: 0 });
        return;
      }
      const hangs = row.hangTests || [];
      const shownHangs = Math.min(hangs.length, 3);
      const extraHangs = Math.max(0, hangs.length - 3);
      const hangLineCount = shownHangs + (extraHangs > 0 ? 1 : 0);

      if (row.rowType === 'hang') {
        const height = Math.max(76, 28 + hangLineCount * 34);
        rowLayouts.push({ row, height, shownCount: 0, extraCount: 0, shownHangs, extraHangs });
        return;
      }
      if (row.rowType === 'plan') {
        const planLines = Math.min(row.plans.length, 3);
        const height = Math.max(76, 28 + (planLines + hangLineCount) * 34);
        rowLayouts.push({ row, height, shownCount: 0, extraCount: 0, shownHangs, extraHangs });
        return;
      }
      // 每行最多排 2 个线路胶囊，最多展示 8 条（超出显示 +N 条）
      const shownCount = Math.min(row.routes.length, 8);
      const pillRows = Math.max(1, Math.ceil(shownCount / 2));
      const extraTag = row.routes.length > 8 ? 1 : 0;
      const planTagRows = row.rowType === 'both' ? Math.min(row.plans.length, 2) : 0;
      const contentH = 28 + (pillRows + extraTag + planTagRows + hangLineCount) * 34;
      const height = Math.max(76, contentH);
      rowLayouts.push({
        row,
        height,
        shownCount,
        extraCount: Math.max(0, row.routes.length - 8),
        shownHangs,
        extraHangs
      });
    });
  }

  const rowsTotalH = rowLayouts.reduce((sum, r) => sum + r.height, 0);
  const totalH = pad + headerH + 22 + kpiH + 24 + tableHeadH + rowsTotalH + 20 + footerH;

  return { W, totalH, pad, headerH, kpiH, tableHeadH, footerH, cols, rowLayouts };
}

/**
 * 绘制一周 / 一月攀岩记录表格海报
 */
function drawClimbingTablePoster(canvas, ctx, tableData, profile) {
  const layout = layoutClimbingTable(tableData);
  const { W, totalH, pad, headerH, kpiH, tableHeadH, cols, rowLayouts } = layout;
  // 防止长月表超过部分机型 GPU 4096px 纹理高度上限导致导出空白
  const maxSafeDpr = Math.max(1, Math.floor((4096 / totalH) * 10) / 10);
  const dpr = Math.min(getPixelRatio(), maxSafeDpr);

  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(totalH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // 1. 清新浅薄荷画布底色
  const bgGrad = ctx.createLinearGradient(0, 0, 0, totalH);
  bgGrad.addColorStop(0, '#EDF9F6');
  bgGrad.addColorStop(1, '#F4F9FC');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, totalH);

  // 2. 顶部清新薄荷青-晴空蓝渐变头图
  const cardW = W - pad * 2;
  let y = pad;

  const headGrad = ctx.createLinearGradient(pad, y, pad + cardW, y + headerH);
  headGrad.addColorStop(0, '#0D9488');
  headGrad.addColorStop(0.55, '#14B8A6');
  headGrad.addColorStop(1, '#38BDF8');
  fillRoundRect(ctx, pad, y, cardW, headerH, 26, headGrad);

  // 柔和装饰圆圈
  ctx.save();
  drawRoundRect(ctx, pad, y, cardW, headerH, 26);
  ctx.clip();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.beginPath();
  ctx.arc(pad + cardW - 40, y + 36, 90, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(pad + cardW - 130, y + headerH + 10, 74, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 品牌徽章
  fillRoundRect(ctx, pad + 28, y + 26, 214, 34, 17, 'rgba(255, 255, 255, 0.22)');
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '600 18px sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('攀岩之神 · CLIMBING LOG', pad + 42, y + 43);

  // 标题
  ctx.font = 'bold 38px sans-serif';
  ctx.fillText(tableData.title, pad + 28, y + 104);

  // 日期范围 & 岩友信息
  ctx.font = '500 22px sans-serif';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
  ctx.fillText(`周期：${tableData.rangeText}`, pad + 28, y + 150);

  const climberMeta = `${profile.nickname || '攀岩之神'}  |  抱石 ${profile.boulderLevel || 'V3'} · 先锋 ${profile.leadLevel || '5.10d'}`;
  ctx.font = '500 20px sans-serif';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
  ctx.fillText(truncateText(ctx, climberMeta, cardW - 56), pad + 28, y + 182);

  // 3. 四格 KPI 汇总卡
  y += headerH + 22;
  fillRoundRect(ctx, pad, y, cardW, kpiH, 22, '#FFFFFF');
  strokeRoundRect(ctx, pad, y, cardW, kpiH, 22, '#D9ECE7', 1.5);

  const kpis = [
    { label: '打卡天数', val: `${tableData.stats.climbDays} 天`, color: '#1E6B4B' },
    { label: '计划天数', val: `${tableData.stats.planDays || 0} 天`, color: '#A63A5B' },
    { label: '记录线路', val: `${tableData.stats.totalRoutes} 条`, color: '#0284C7' }
  ];
  if ((tableData.stats.hangCount || 0) > 0) {
    kpis.push({ label: '指力测验', val: `${tableData.stats.hangCount} 次`, color: '#0EA5E9' });
  }
  kpis.push({ label: '常去岩馆', val: tableData.stats.topGym, color: '#0D9488' });
  const kpiCellW = cardW / kpis.length;
  const kpiValFont = kpis.length >= 5 ? 'bold 24px sans-serif' : 'bold 28px sans-serif';
  const kpiLblFont = kpis.length >= 5 ? '500 18px sans-serif' : '500 20px sans-serif';
  kpis.forEach((item, idx) => {
    const cx = pad + kpiCellW * idx + kpiCellW / 2;
    if (idx > 0) {
      ctx.strokeStyle = '#E6F2EF';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad + kpiCellW * idx, y + 24);
      ctx.lineTo(pad + kpiCellW * idx, y + kpiH - 24);
      ctx.stroke();
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = item.color;
    ctx.font = kpiValFont;
    ctx.fillText(truncateText(ctx, item.val, kpiCellW - 14), cx, y + 48);

    ctx.fillStyle = '#64748B';
    ctx.font = kpiLblFont;
    ctx.fillText(item.label, cx, y + 90);
  });

  // 4. 表格容器（带圆角裁剪）
  y += kpiH + 24;
  const tableBodyH = rowLayouts.reduce((s, r) => s + r.height, 0);
  const tableTotalH = tableHeadH + tableBodyH;

  ctx.save();
  drawRoundRect(ctx, pad, y, cardW, tableTotalH, 22);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.clip();

  // 表头
  ctx.fillStyle = '#E3F6F2';
  ctx.fillRect(pad, y, cardW, tableHeadH);

  const headers = ['日期', '岩馆', '线路 / 计划 / 指力', '状态 / 备注'];
  let colX = pad;
  ctx.fillStyle = '#0F766E';
  ctx.font = 'bold 22px sans-serif';
  ctx.textBaseline = 'middle';

  headers.forEach((title, idx) => {
    if (idx > 0) {
      ctx.strokeStyle = '#CBEAE3';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(colX, y);
      ctx.lineTo(colX, y + tableTotalH);
      ctx.stroke();
    }
    ctx.textAlign = idx === 2 ? 'left' : 'center';
    const tx = idx === 2 ? colX + 16 : colX + cols[idx] / 2;
    ctx.fillText(title, tx, y + tableHeadH / 2);
    colX += cols[idx];
  });

  // 表格数据行
  let rowY = y + tableHeadH;
  rowLayouts.forEach((item, idx) => {
    const h = item.height;

    if (item.isEmptyPlaceholder) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(pad, rowY, cardW, h);
      ctx.fillStyle = '#94A3B8';
      ctx.font = '500 24px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('该周期暂无攀爬打卡、计划或指力测验记录！', pad + cardW / 2, rowY + h / 2);
      rowY += h;
      return;
    }

    const row = item.row;
    // 行底色：纯计划行使用极淡浅粉底，纯指力行使用极淡浅天蓝底，其余使用柔和斑马纹
    if (row.rowType === 'plan') {
      ctx.fillStyle = '#FFF7FA';
    } else if (row.rowType === 'hang') {
      ctx.fillStyle = '#F4FAFF';
    } else {
      ctx.fillStyle = idx % 2 === 0 ? '#FFFFFF' : '#F8FCFB';
    }
    ctx.fillRect(pad, rowY, cardW, h);

    // 顶部分割线
    ctx.strokeStyle = '#E6F2EF';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad, rowY);
    ctx.lineTo(pad + cardW, rowY);
    ctx.stroke();

    // 竖线重绘（防止被斑马纹盖住）
    let vx = pad;
    for (let c = 1; c < cols.length; c++) {
      vx += cols[c - 1];
      ctx.beginPath();
      ctx.moveTo(vx, rowY);
      ctx.lineTo(vx, rowY + h);
      ctx.stroke();
    }

    // 第 1 列：日期 + 星期
    const c0Center = pad + cols[0] / 2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = row.isEmpty ? '#94A3B8' : '#1E293B';
    ctx.font = 'bold 22px sans-serif';
    ctx.fillText(row.shortDate, c0Center, rowY + h / 2 - 12);
    const hasSecretRow = row.hasSecretLog || row.hasSecretPlan;
    ctx.fillStyle = row.isEmpty
      ? '#CBD5E1'
      : (hasSecretRow ? '#6D28D9' : (row.rowType === 'plan' ? '#A63A5B' : (row.rowType === 'hang' ? '#0284C7' : '#0D9488')));
    ctx.font = '500 18px sans-serif';
    ctx.fillText(row.weekLabel, c0Center, rowY + h / 2 + 14);

    // 第 2 列：岩馆 / 训练类型
    const c1X = pad + cols[0];
    const c1Center = c1X + cols[1] / 2;
    if (row.isEmpty) {
      ctx.fillStyle = '#CBD5E1';
      ctx.font = '500 20px sans-serif';
      ctx.fillText('休息日', c1Center, rowY + h / 2);
    } else {
      ctx.fillStyle = hasSecretRow ? '#5B21B6' : (row.rowType === 'plan' ? '#9E3B5A' : (row.rowType === 'hang' ? '#0284C7' : '#1E293B'));
      ctx.font = '600 21px sans-serif';
      const gymLines = wrapTextLines(ctx, row.gym, cols[1] - 18, 2);
      const startGY = rowY + h / 2 - ((gymLines.length - 1) * 26) / 2;
      gymLines.forEach((line, li) => {
        ctx.fillText(line, c1Center, startGY + li * 26);
      });
    }

    // 第 3 列：线路详情 / 计划详情 / 指力测验
    const c2X = c1X + cols[1];
    const drawHangPills = (startY) => {
      const hangs = row.hangTests || [];
      if (hangs.length === 0) return startY;
      const baseX = c2X + 12;
      const pW = cols[2] - 24;
      let hy = startY;
      const shown = hangs.slice(0, item.shownHangs || 3);
      shown.forEach((ht) => {
        fillRoundRect(ctx, baseX, hy, pW, 28, 14, '#E6F4FE');
        strokeRoundRect(ctx, baseX, hy, pW, 28, 14, '#C5E4FC', 1);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#0369A1';
        ctx.font = '600 16px sans-serif';
        const loadPart = ht.load && ht.load !== '自重' ? ` ${ht.load}` : '';
        const txt = `指力 · ${ht.grip}${loadPart} · ${ht.durationSec}s`;
        ctx.fillText(truncateText(ctx, txt, pW - 20), baseX + 10, hy + 14);
        hy += 34;
      });
      if (item.extraHangs > 0) {
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#0284C7';
        ctx.font = '600 17px sans-serif';
        ctx.fillText(`+ 另有 ${item.extraHangs} 次指力测验`, baseX + 4, hy + 12);
        hy += 34;
      }
      return hy;
    };

    if (row.isEmpty) {
      ctx.textAlign = 'left';
      ctx.fillStyle = '#CBD5E1';
      ctx.font = '500 20px sans-serif';
      ctx.fillText('—', c2X + 18, rowY + h / 2);
    } else if (row.rowType === 'hang') {
      const totalHangLines = (item.shownHangs || 0) + (item.extraHangs > 0 ? 1 : 0);
      const startHY = rowY + Math.max(14, (h - totalHangLines * 34 + 6) / 2);
      drawHangPills(startHY);
    } else if (row.rowType === 'plan') {
      const baseX = c2X + 12;
      const shownPlans = row.plans.slice(0, 3);
      const totalLines = shownPlans.length + (item.shownHangs || 0) + (item.extraHangs > 0 ? 1 : 0);
      let nextPY = rowY + Math.max(14, (h - totalLines * 34 + 6) / 2);
      shownPlans.forEach((p) => {
        const pillW = cols[2] - 24;
        fillRoundRect(ctx, baseX, nextPY, pillW, 28, 14, p.isSecret ? '#EDE9FE' : '#FBE0E8');
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = p.isSecret ? '#6D28D9' : '#9E3B5A';
        ctx.font = '600 17px sans-serif';
        const prefix = p.isSecret ? '✦ 秘密计划 · ' : '计划 · ';
        const txt = `${prefix}${p.timeSlot}${p.goal ? ' · ' + p.goal : ''}`;
        ctx.fillText(truncateText(ctx, txt, pillW - 22), baseX + 12, nextPY + 14);
        nextPY += 34;
      });
      drawHangPills(nextPY);
    } else {
      const pillW = 128;
      const pillH = 28;
      const gapX = 8;
      const gapY = 6;
      const baseX = c2X + 12;
      let nextY = rowY + 14;

      if (row.routes.length === 0) {
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = row.hasSecretLog ? '#6D28D9' : '#64748B';
        ctx.font = '500 19px sans-serif';
        ctx.fillText(row.hasSecretLog ? '✦ 秘密打卡（暂未填线路）' : '已打卡（暂未填线路）', baseX + 4, nextY + 14);
        nextY += 34;
      } else {
        for (let rIdx = 0; rIdx < item.shownCount; rIdx++) {
          const rt = row.routes[rIdx];
          const pr = Math.floor(rIdx / 2);
          const pc = rIdx % 2;
          const px = baseX + pc * (pillW + gapX);
          const py = nextY + pr * (pillH + gapY);

          fillRoundRect(ctx, px, py, pillW, pillH, 14, row.hasSecretLog ? '#F3EEFF' : '#EAF7F1');
          strokeRoundRect(ctx, px, py, pillW, pillH, 14, row.hasSecretLog ? '#D8CCFE' : '#CDE8DA', 1);

          ctx.beginPath();
          ctx.arc(px + 14, py + pillH / 2, 6, 0, Math.PI * 2);
          ctx.fillStyle = rt.colorHex || '#14B8A6';
          ctx.fill();
          ctx.strokeStyle = rt.colorBorder || '#0D9488';
          ctx.lineWidth = 1;
          ctx.stroke();

          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = '#1E293B';
          ctx.font = '600 17px sans-serif';
          const label = `${rt.grade || ''} ${rt.status || ''}`.trim();
          ctx.fillText(truncateText(ctx, label, pillW - 28), px + 25, py + pillH / 2);
        }

        const pillRows = Math.ceil(item.shownCount / 2);
        nextY += pillRows * (pillH + gapY);

        if (item.extraCount > 0) {
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = row.hasSecretLog ? '#6D28D9' : '#0D9488';
          ctx.font = '600 18px sans-serif';
          ctx.fillText(`+ 另有 ${item.extraCount} 条线路`, baseX + 4, nextY + 12);
          nextY += 34;
        }
      }

      // 若同一天既有打卡又有计划，附加柔和浅粉/浅紫计划条
      if (row.rowType === 'both' && row.plans.length > 0) {
        row.plans.slice(0, 2).forEach((p) => {
          const pW = cols[2] - 24;
          fillRoundRect(ctx, baseX, nextY, pW, 28, 14, p.isSecret ? '#EDE9FE' : '#FBE0E8');
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = p.isSecret ? '#6D28D9' : '#9E3B5A';
          ctx.font = '600 17px sans-serif';
          const prefix = p.isSecret ? '✦ 秘密计划 · ' : '计划 · ';
          const txt = `${prefix}${p.gym} ${p.timeSlot}`;
          ctx.fillText(truncateText(ctx, txt, pW - 22), baseX + 12, nextY + 14);
          nextY += 34;
        });
      }

      // 附加当日指力测验记录
      drawHangPills(nextY);
    }

    // 第 4 列：状态 / 备注
    const c3X = c2X + cols[2];
    const c3Center = c3X + cols[3] / 2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (row.isEmpty) {
      ctx.fillStyle = '#CBD5E1';
      ctx.font = '500 20px sans-serif';
      ctx.fillText('—', c3Center, rowY + h / 2);
    } else if (row.rowType === 'hang') {
      const cnt = (row.hangTests || []).length;
      fillRoundRect(ctx, c3Center - 46, rowY + h / 2 - 15, 92, 30, 15, '#E6F4FE');
      ctx.fillStyle = '#0284C7';
      ctx.font = '600 17px sans-serif';
      ctx.fillText(`指力 ${cnt} 次`, c3Center, rowY + h / 2);
    } else if (row.rowType === 'plan') {
      const pillW = row.hasSecretPlan ? 104 : 88;
      const hasHang = (row.hangTests || []).length > 0;
      const planY = hasHang ? rowY + h / 2 - 14 : rowY + h / 2;
      fillRoundRect(ctx, c3Center - pillW / 2, planY - 15, pillW, 30, 15, row.hasSecretPlan ? '#EDE9FE' : '#FBE0E8');
      ctx.fillStyle = row.hasSecretPlan ? '#6D28D9' : '#9E3B5A';
      ctx.font = '600 17px sans-serif';
      ctx.fillText(row.hasSecretPlan ? '✦ 秘密计划' : '计划前往', c3Center, planY);
      if (hasHang) {
        ctx.fillStyle = '#0284C7';
        ctx.font = '500 16px sans-serif';
        ctx.fillText(`+ 指力 ${row.hangTests.length} 次`, c3Center, rowY + h / 2 + 18);
      }
    } else {
      const hangLen = (row.hangTests || []).length;
      const subNote = row.notes || (hangLen > 0 ? `含指力测验 ${hangLen} 次` : '');
      if (row.hasSecretLog) {
        const badgeY = subNote ? rowY + h / 2 - 34 : rowY + h / 2 - 24;
        fillRoundRect(ctx, c3Center - 48, badgeY, 96, 22, 11, '#EDE9FE');
        ctx.fillStyle = '#6D28D9';
        ctx.font = '600 15px sans-serif';
        ctx.fillText('✦ 秘密打卡', c3Center, badgeY + 11);
      }
      ctx.fillStyle = row.hasSecretLog ? '#5B21B6' : '#1E6B4B';
      ctx.font = 'bold 21px sans-serif';
      const countY = row.hasSecretLog
        ? (subNote ? rowY + h / 2 + 2 : rowY + h / 2 + 12)
        : (subNote ? rowY + h / 2 - 14 : rowY + h / 2);
      ctx.fillText(`${row.routeCount} 条`, c3Center, countY);

      if (subNote) {
        ctx.fillStyle = row.notes ? '#64748B' : '#0284C7';
        ctx.font = '500 16px sans-serif';
        const notesY = row.hasSecretLog ? rowY + h / 2 + 26 : rowY + h / 2 + 14;
        ctx.fillText(truncateText(ctx, subNote, cols[3] - 16), c3Center, notesY);
      }
    }

    rowY += h;
  });

  ctx.restore();
  strokeRoundRect(ctx, pad, y, cardW, tableTotalH, 22, '#CDE7E1', 1.5);

  // 5. 底部清爽页脚
  const footY = y + tableTotalH + 46;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#64748B';
  ctx.font = '500 20px sans-serif';
  ctx.fillText(`生成于 ${storage.formatDate()}`, pad + 8, footY);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#0D9488';
  ctx.font = '600 20px sans-serif';
  ctx.fillText('攀岩之神 · 记录每一次向上攀登', W - pad - 8, footY);

  return { width: W, height: totalH, dpr };
}

/**
 * 将云存储 / 网络 / 本地头像下载为 Canvas 可直接绘制的本地路径
 */
function downloadAvatarForCanvas(avatarUrl) {
  return new Promise((resolve) => {
    const fallback = '/images/default-avatar.png';
    if (!avatarUrl || avatarUrl.startsWith('/images/')) {
      resolve(avatarUrl || fallback);
      return;
    }
    if (avatarUrl.startsWith('cloud://') && wx.cloud) {
      wx.cloud.downloadFile({
        fileID: avatarUrl,
        success: (res) => resolve((res && res.tempFilePath) || fallback),
        fail: () => resolve(fallback)
      });
      return;
    }
    if (avatarUrl.startsWith('http://') || avatarUrl.startsWith('https://')) {
      wx.downloadFile({
        url: avatarUrl,
        success: (res) => resolve((res && res.tempFilePath) || fallback),
        fail: () => resolve(fallback)
      });
      return;
    }
    resolve(avatarUrl);
  });
}

function loadCanvasImage(canvas, src) {
  return new Promise((resolve) => {
    const img = canvas.createImage();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function getVisibleCardSections(profile = {}, apeInfo = {}) {
  const pub = (profile && profile.publicFields && typeof profile.publicFields === 'object')
    ? profile.publicFields
    : {};
  const isPub = (key) => pub[key] !== false;

  const abilities = [];
  if (isPub('boulderLevel')) {
    abilities.push({ label: '抱石能力', val: profile.boulderLevel || 'V3', bg: '#E6F7F4', color: '#0D9488' });
  }
  if (isPub('leadLevel')) {
    abilities.push({ label: '先锋能力', val: profile.leadLevel || '5.10d', bg: '#E0F2FE', color: '#0284C7' });
  }
  if (isPub('topRopeLevel')) {
    abilities.push({ label: '顶绳能力', val: profile.topRopeLevel || '5.11a', bg: '#DCFCE7', color: '#15803D' });
  }

  const bodyItems = [];
  if (isPub('height')) {
    bodyItems.push({ label: '身高', val: profile.height ? `${profile.height}cm` : '--', highlight: false });
  }
  if (isPub('weight')) {
    bodyItems.push({ label: '体重', val: profile.weight ? `${profile.weight}kg` : '--', highlight: false });
  }
  if (isPub('wingspan')) {
    bodyItems.push({ label: '臂展', val: profile.wingspan ? `${profile.wingspan}cm` : '--', highlight: false });
  }
  const showApe = isPub('height') && isPub('wingspan');
  if (showApe) {
    bodyItems.push({ label: 'Ape Index', val: (apeInfo && apeInfo.display) || '--', highlight: true });
  }

  return { abilities, bodyItems, showApe };
}

function calcClimberCardHeight(profile = {}, apeInfo = {}) {
  const { abilities, bodyItems } = getVisibleCardSections(profile, apeInfo);
  const pad = 36;
  const heroH = 290;
  let curY = pad + heroH;
  if (abilities.length > 0) curY += 34 + 26 + 128;
  if (bodyItems.length > 0) curY += 40 + 28 + 112;
  // 攀岩生涯统计区 + 底部品牌栏 + 底部外边距
  curY += 40 + 28 + 120 + 44 + 86 + pad;
  return curY;
}

/**
 * 绘制岩友资料卡海报（仅展示用户设为公开的攀岩能力与身体数据）
 */
async function drawClimberCardPoster(canvas, ctx, data) {
  const { profile, cityText, apeInfo, career } = data;
  const { abilities, bodyItems, showApe } = getVisibleCardSections(profile, apeInfo);
  const W = 750;
  const H = calcClimberCardHeight(profile, apeInfo);
  const dpr = getPixelRatio();

  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // 1. 清新浅青-晴空蓝画布底色
  const bgGrad = ctx.createLinearGradient(0, 0, W, H);
  bgGrad.addColorStop(0, '#E3F7F3');
  bgGrad.addColorStop(0.5, '#EFF8FB');
  bgGrad.addColorStop(1, '#E2F2FE');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, W, H);

  // 背景柔和光圈
  ctx.fillStyle = 'rgba(20, 184, 166, 0.12)';
  ctx.beginPath();
  ctx.arc(80, 90, 140, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
  ctx.beginPath();
  ctx.arc(W - 60, H - 90, 160, 0, Math.PI * 2);
  ctx.fill();

  // 2. 居中纯白大卡片
  const pad = 36;
  const cardW = W - pad * 2;
  const cardH = H - pad * 2;
  ctx.save();
  ctx.shadowColor = 'rgba(13, 148, 136, 0.14)';
  ctx.shadowBlur = 28;
  ctx.shadowOffsetY = 12;
  fillRoundRect(ctx, pad, pad, cardW, cardH, 34, '#FFFFFF');
  ctx.restore();

  // 3. 顶部薄荷青-晴空蓝渐变身份区
  const heroH = 290;
  ctx.save();
  drawRoundRect(ctx, pad, pad, cardW, heroH, 34);
  ctx.clip();

  const heroGrad = ctx.createLinearGradient(pad, pad, pad + cardW, pad + heroH);
  heroGrad.addColorStop(0, '#0D9488');
  heroGrad.addColorStop(0.55, '#14B8A6');
  heroGrad.addColorStop(1, '#38BDF8');
  ctx.fillStyle = heroGrad;
  ctx.fillRect(pad, pad, cardW, heroH);

  // 底部拉直衔接下方白卡
  ctx.fillRect(pad, pad + heroH - 36, cardW, 36);

  // 装饰光环
  ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.beginPath();
  ctx.arc(pad + cardW - 50, pad + 56, 108, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(pad + 90, pad + heroH - 20, 76, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // 顶部小徽章
  fillRoundRect(ctx, pad + 34, pad + 30, 248, 38, 19, 'rgba(255, 255, 255, 0.24)');
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '600 19px sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('CLIMBER CARD · 岩友资料卡', pad + 48, pad + 49);

  // 头像绘制（圆角裁剪）
  const avatarPath = await downloadAvatarForCanvas(profile.avatarUrl);
  const avatarImg = await loadCanvasImage(canvas, avatarPath);
  const avX = pad + 36;
  const avY = pad + 98;
  const avSize = 148;

  fillRoundRect(ctx, avX - 5, avY - 5, avSize + 10, avSize + 10, 34, 'rgba(255, 255, 255, 0.45)');
  ctx.save();
  drawRoundRect(ctx, avX, avY, avSize, avSize, 30);
  ctx.clip();
  if (avatarImg) {
    // 居中裁剪 aspectFill
    const iw = avatarImg.width || avSize;
    const ih = avatarImg.height || avSize;
    const scale = Math.max(avSize / iw, avSize / ih);
    const dw = iw * scale;
    const dh = ih * scale;
    ctx.drawImage(avatarImg, avX + (avSize - dw) / 2, avY + (avSize - dh) / 2, dw, dh);
  } else {
    ctx.fillStyle = '#E6F7F4';
    ctx.fillRect(avX, avY, avSize, avSize);
  }
  ctx.restore();

  // 昵称与城市
  const infoX = avX + avSize + 28;
  const infoMaxW = cardW - (infoX - pad) - 32;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 42px sans-serif';
  ctx.fillText(truncateText(ctx, profile.nickname || '攀岩之神', infoMaxW), infoX, avY + 46);

  const cleanCity = String(cityText || '未设置城市').replace(/^📍\s*/, '');
  const cityPillText = `位置：${cleanCity}`;
  ctx.font = '500 22px sans-serif';
  const pillW = Math.min(infoMaxW, ctx.measureText(cityPillText).width + 36);
  fillRoundRect(ctx, infoX, avY + 86, pillW, 42, 21, 'rgba(255, 255, 255, 0.24)');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(truncateText(ctx, cityPillText, pillW - 28), infoX + 18, avY + 107);

  // 4. 核心攀岩能力（仅绘制公开项）
  let curY = pad + heroH;
  const innerX = pad + 32;
  const innerW = cardW - 64;

  if (abilities.length > 0) {
    curY += 34;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#1E293B';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText('攀岩能力等级', innerX, curY);

    curY += 26;
    const abGap = 16;
    const abW = (innerW - abGap * (abilities.length - 1)) / abilities.length;
    const abH = 128;

    abilities.forEach((ab, idx) => {
      const ax = innerX + idx * (abW + abGap);
      fillRoundRect(ctx, ax, curY, abW, abH, 22, ab.bg);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = ab.color;
      ctx.font = 'bold 38px sans-serif';
      ctx.fillText(ab.val, ax + abW / 2, curY + 48);

      ctx.fillStyle = '#475569';
      ctx.font = '600 21px sans-serif';
      ctx.fillText(ab.label, ax + abW / 2, curY + 94);
    });
    curY += abH;
  }

  // 5. 身体指标与 Ape Index（仅绘制公开项）
  if (bodyItems.length > 0) {
    curY += 40;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#1E293B';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText(showApe ? '身体数据与 Ape Index' : '身体数据', innerX, curY);

    if (showApe) {
      const apeBadge = (apeInfo && apeInfo.label) || '未计算';
      ctx.font = '600 20px sans-serif';
      const apeBadgeW = ctx.measureText(apeBadge).width + 32;
      fillRoundRect(ctx, innerX + innerW - apeBadgeW, curY - 18, apeBadgeW, 36, 18, '#E6F7F4');
      ctx.textAlign = 'center';
      ctx.fillStyle = '#0F766E';
      ctx.fillText(apeBadge, innerX + innerW - apeBadgeW / 2, curY);
    }

    curY += 28;
    const bodyGap = 14;
    const bodyW = (innerW - bodyGap * (bodyItems.length - 1)) / bodyItems.length;
    const bodyH = 112;

    bodyItems.forEach((b, idx) => {
      const bx = innerX + idx * (bodyW + bodyGap);
      fillRoundRect(ctx, bx, curY, bodyW, bodyH, 18, b.highlight ? '#E6F7F4' : '#F4F9F8');
      if (b.highlight) {
        strokeRoundRect(ctx, bx, curY, bodyW, bodyH, 18, '#99DDD0', 1.5);
      }
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = b.highlight ? '#0D9488' : '#1E293B';
      ctx.font = 'bold 26px sans-serif';
      ctx.fillText(truncateText(ctx, b.val, bodyW - 14), bx + bodyW / 2, curY + 42);

      ctx.fillStyle = '#64748B';
      ctx.font = '500 20px sans-serif';
      ctx.fillText(b.label, bx + bodyW / 2, curY + 82);
    });
    curY += bodyH;
  }

  // 6. 攀岩生涯统计
  curY += 40;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#1E293B';
  ctx.font = 'bold 26px sans-serif';
  ctx.fillText('攀岩生涯概览', innerX, curY);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#64748B';
  ctx.font = '500 18px sans-serif';
  ctx.fillText('最长悬挂：20mm 自重任意握法', innerX + innerW, curY);

  curY += 28;
  const carH = 120;
  fillRoundRect(ctx, innerX, curY, innerW, carH, 22, '#F4F9F8');
  strokeRoundRect(ctx, innerX, curY, innerW, carH, 22, '#DCECE8', 1.5);

  const carItems = [
    { label: '打卡天数', val: `${career.climbDays || 0}` },
    { label: '去过岩馆', val: `${career.gymCount || 0}` },
    { label: '记录线路', val: `${career.totalRoutes || 0}` },
    { label: '最长悬挂', val: career.bestHangStr || '--' }
  ];
  const carColW = innerW / 4;
  carItems.forEach((c, idx) => {
    const cx = innerX + carColW * idx + carColW / 2;
    if (idx > 0) {
      ctx.strokeStyle = '#DCECE8';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(innerX + carColW * idx, curY + 24);
      ctx.lineTo(innerX + carColW * idx, curY + carH - 24);
      ctx.stroke();
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#0F766E';
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText(truncateText(ctx, c.val, carColW - 16), cx, curY + 46);

    ctx.fillStyle = '#64748B';
    ctx.font = '500 20px sans-serif';
    ctx.fillText(c.label, cx, curY + 88);
  });

  // 7. 卡片底部品牌栏
  const footLineY = pad + cardH - 86;
  ctx.strokeStyle = '#E6F2EF';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(innerX, footLineY);
  ctx.lineTo(innerX + innerW, footLineY);
  ctx.stroke();

  const footTextY = footLineY + 42;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#0D9488';
  ctx.font = 'bold 24px sans-serif';
  ctx.fillText('攀岩之神 · 岩友资料卡', innerX, footTextY);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#94A3B8';
  ctx.font = '500 20px sans-serif';
  ctx.fillText(`更新于 ${storage.formatDate()}`, innerX + innerW, footTextY);

  return { width: W, height: H, dpr };
}

/**
 * 导出 Canvas 2D 为本地临时高清 PNG 图片
 */
function exportCanvasToTempFile(canvas, width, height, dpr) {
  return new Promise((resolve, reject) => {
    wx.canvasToTempFilePath({
      canvas,
      destWidth: canvas.width || Math.round(width * dpr),
      destHeight: canvas.height || Math.round(height * dpr),
      fileType: 'png',
      quality: 1,
      success: (res) => resolve(res.tempFilePath),
      fail: (err) => reject(err)
    });
  });
}

/**
 * 保存图片到手机本地相册（含拒绝权限后的设置页恢复引导）
 */
function saveImageToAlbum(filePath) {
  return new Promise((resolve) => {
    const doSave = () => {
      wx.saveImageToPhotosAlbum({
        filePath,
        success: () => {
          wx.showToast({ title: '已保存到相册', icon: 'success' });
          resolve(true);
        },
        fail: (err) => {
          const msg = String((err && err.errMsg) || '');
          if (msg.includes('cancel')) {
            resolve(false);
            return;
          }
          if (msg.includes('auth deny') || msg.includes('authorize') || msg.includes('deny')) {
            wx.showModal({
              title: '需要相册写入权限',
              content: '请在设置中开启「保存到相册」权限，开启后即可保存图片。',
              confirmText: '去设置',
              success: (mRes) => {
                if (!mRes.confirm) {
                  resolve(false);
                  return;
                }
                wx.openSetting({
                  success: (sRes) => {
                    if (sRes && sRes.authSetting && sRes.authSetting['scope.writePhotosAlbum']) {
                      doSave();
                    } else {
                      wx.showToast({ title: '未开启相册权限', icon: 'none' });
                      resolve(false);
                    }
                  },
                  fail: () => resolve(false)
                });
              }
            });
            return;
          }
          wx.showToast({ title: '保存失败，请重试', icon: 'none' });
          resolve(false);
        }
      });
    };

    doSave();
  });
}

module.exports = {
  buildWeekTableData,
  buildMonthTableData,
  layoutClimbingTable,
  drawClimbingTablePoster,
  calcClimberCardHeight,
  drawClimberCardPoster,
  exportCanvasToTempFile,
  saveImageToAlbum
};
