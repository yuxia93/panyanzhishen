const social = require('../../utils/social');
const routePoints = require('../../utils/route-points');

Page({
  data: {
    loading: true,
    activeTab: 'boulder',
    activeBreakdown: [],
    showRuleModal: false,
    boulderRules: routePoints.BOULDER_POINT_RULES,
    leadRules: routePoints.LEAD_POINT_RULES,
    rankThemes: routePoints.RANK_THEMES,
    stats: {
      totalRoutes: 0,
      completedCount: 0,
      pendingCount: 0,
      totalPoints: 0,
      minorPoints: 0,
      rank: 0,
      rankInfo: routePoints.getRankTheme(0),
      nextRank: 1,
      nextRankLabel: '1段',
      nextRequirements: [],
      boulderCount: 0,
      boulderPoints: 0,
      leadCount: 0,
      leadPoints: 0,
      highestBoulder: '--',
      highestLead: '--',
      boulderBreakdown: [],
      leadBreakdown: [],
      gymStats: []
    }
  },

  onShow() {
    this.loadStats();
  },

  async onPullDownRefresh() {
    await this.loadStats();
    wx.stopPullDownRefresh();
  },

  async loadStats() {
    this.setData({ loading: true });
    try {
      const res = await social.listMyRoutes();
      const stats = routePoints.computeRouteStats(res.routes || []);
      let activeTab = this.data.activeTab;
      // 若抱石暂无完攀而难度有完攀，自动切到难度方便查看
      if (activeTab === 'boulder' && stats.boulderCount === 0 && stats.leadCount > 0) {
        activeTab = 'lead';
      }
      this.setData({
        loading: false,
        stats,
        activeTab,
        activeBreakdown: activeTab === 'lead' ? stats.leadBreakdown : stats.boulderBreakdown
      });
    } catch (err) {
      console.warn('[route-stats] loadStats failed:', err);
      this.setData({ loading: false });
    }
  },

  switchTab(e) {
    const tab = e.currentTarget.dataset.tab === 'lead' ? 'lead' : 'boulder';
    const stats = this.data.stats;
    this.setData({
      activeTab: tab,
      activeBreakdown: tab === 'lead' ? stats.leadBreakdown : stats.boulderBreakdown
    });
  },

  openRuleModal() {
    this.setData({ showRuleModal: true });
  },

  closeRuleModal() {
    this.setData({ showRuleModal: false });
  },

  noop() {}
});
