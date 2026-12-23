<template>
  <div class="leaderboard-manager">
    <div class="toolbar">
      <span class="title">排行榜列表</span>
      <el-button link @click="fetchBoards">
        <Icon icon="mdi:refresh" class="mr-1" />
        刷新
      </el-button>
    </div>

    <el-table :data="boards" style="width: 100%" empty-text="暂无排行榜">
      <el-table-column prop="board" label="榜单名" min-width="140" />
      <el-table-column label="状态" width="100">
        <template #default="{ row }">
          <el-tag :type="row.hidden ? 'info' : 'success'">
            {{ row.hidden ? "已隐藏" : "显示中" }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="total" label="玩家数" width="100" align="center" />
      <el-table-column label="更新时间" width="180" align="center">
        <template #default="{ row }">
          {{ formatTime(row.updatedAt) }}
        </template>
      </el-table-column>
      <el-table-column label="操作" width="280" fixed="right" align="center">
        <template #default="{ row }">
          <el-button link type="primary" @click="viewEntries(row.board)">
            查看条目
          </el-button>
          <el-button
            link
            :type="row.hidden ? 'success' : 'warning'"
            @click="toggleVisibility(row)"
          >
            {{ row.hidden ? "恢复显示" : "隐藏" }}
          </el-button>
          <el-button link type="danger" @click="clearBoard(row)">
            清空
          </el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog
      v-model="entriesVisible"
      :title="`排行榜条目 - ${currentBoard}`"
      width="900px"
    >
      <el-table :data="entries" style="width: 100%" empty-text="暂无数据">
        <el-table-column prop="rank" label="名次" width="70" align="center" />
        <el-table-column prop="userId" label="用户 ID" min-width="140" show-overflow-tooltip />
        <el-table-column prop="nickname" label="昵称" min-width="100" show-overflow-tooltip />
        <el-table-column prop="score" label="分数" width="130" align="right" />
        <el-table-column label="附加信息" min-width="160" show-overflow-tooltip>
          <template #default="{ row }">
            {{ row.metadata === null || row.metadata === undefined ? "-" : JSON.stringify(row.metadata) }}
          </template>
        </el-table-column>
        <el-table-column label="达成时间" width="180" align="center">
          <template #default="{ row }">
            {{ formatTime(row.achievedAt) }}
          </template>
        </el-table-column>
      </el-table>
      <div class="pager">
        <el-pagination
          layout="total, prev, pager, next"
          :total="entriesTotal"
          :page-size="pageSize"
          :current-page="page"
          @current-change="handlePageChange"
        />
      </div>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  getLeaderboards,
  getLeaderboardEntries,
  clearLeaderboard,
  setLeaderboardVisibility,
  type LeaderboardBoard,
} from "../api/game";

const props = defineProps<{ gameKey: string }>();

const boards = ref<LeaderboardBoard[]>([]);
const entriesVisible = ref(false);
const entries = ref<any[]>([]);
const entriesTotal = ref(0);
const page = ref(1);
const pageSize = ref(20);
const currentBoard = ref("");

async function fetchBoards() {
  if (!props.gameKey) return;
  try {
    boards.value = await getLeaderboards(props.gameKey);
  } catch (err) {}
}

watch(
  () => props.gameKey,
  () => {
    boards.value = [];
    fetchBoards();
  },
  { immediate: true }
);

async function viewEntries(board: string) {
  currentBoard.value = board;
  page.value = 1;
  await loadEntries();
  entriesVisible.value = true;
}

async function loadEntries() {
  try {
    const res = await getLeaderboardEntries(props.gameKey, currentBoard.value, {
      page: page.value,
      pageSize: pageSize.value,
    });
    entries.value = res.items;
    entriesTotal.value = res.total;
  } catch (err) {}
}

async function handlePageChange(nextPage: number) {
  page.value = nextPage;
  await loadEntries();
}

async function toggleVisibility(row: LeaderboardBoard) {
  try {
    await setLeaderboardVisibility(props.gameKey, row.board, !row.hidden);
    ElMessage.success(row.hidden ? "已恢复显示" : "已隐藏");
    await fetchBoards();
  } catch (err) {}
}

async function clearBoard(row: LeaderboardBoard) {
  try {
    await ElMessageBox.confirm(
      `确认清空排行榜 "${row.board}" 的所有记录吗？此操作不可恢复。`,
      "清空排行榜",
      {
        confirmButtonText: "确认清空",
        cancelButtonText: "取消",
        type: "warning",
      }
    );
    await clearLeaderboard(props.gameKey, row.board);
    ElMessage.success("排行榜已清空");
    await fetchBoards();
    if (entriesVisible.value && currentBoard.value === row.board) {
      page.value = 1;
      await loadEntries();
    }
  } catch (err) {
    if (err !== "cancel") {
      // 请求错误已由 http 拦截器提示
    }
  }
}

function formatTime(time?: string) {
  if (!time) return "-";
  return new Date(time).toLocaleString();
}
</script>

<style scoped>
.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
}
.title {
  font-weight: 600;
}
.pager {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}
.mr-1 {
  margin-right: 4px;
}
</style>
