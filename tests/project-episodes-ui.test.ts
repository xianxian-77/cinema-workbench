import { test } from "node:test";
import assert from "node:assert/strict";
import type { ProductionProject } from "../src/shared/production-types";
import { episodeLabel, episodesForProject, groupedProjects, projectGroupId } from "../src/renderer/production/project-episodes";

const root = {id: "series", title: "系列故事", script: "第一集原有正文", shots: [{id: "shot-one"}], assets: [{id: "shared"}]} as ProductionProject;
const other = {...root, id: "other"};
const second = {...root, id: "episode-two", parentProjectId: root.id, episodeNumber: 2, episodeTitle: "新的旅程", script: "第二集正文", shots: []};
const third = {...second, id: "episode-three", episodeNumber: 3};

test("旧项目直接作为第一集，项目卡只聚合所属作品并保留精确执行ID", () => {
  const projects = [third, root, other, second];
  assert.deepEqual(groupedProjects(projects).map((project) => project.id), [root.id, other.id]);
  assert.deepEqual(episodesForProject(projects, second).map((project) => project.id), [root.id, second.id, third.id]);
  assert.equal(projectGroupId(third), root.id);
  assert.equal(projectGroupId(root), root.id);
  assert.equal(episodesForProject(projects, second)[0].script, "第一集原有正文");
  assert.equal(episodesForProject(projects, second)[1].script, "第二集正文");
  assert.equal(projects.find((project) => project.id === third.id), third);
});

test("分集标签避免默认集名重复，保留自定义名称", () => {
  assert.equal(episodeLabel(root), "第 1 集");
  assert.equal(episodeLabel(second), "第 2 集 · 新的旅程");
  assert.equal(episodeLabel({...third, episodeTitle: "第3集"}), "第 3 集");
  assert.equal(episodeLabel({...third, episodeTitle: "第 3 集"}), "第 3 集");
  assert.equal(episodeLabel({...third, episodeTitle: " "}), "第 3 集");
});

test('冲突的编号集名明确区分真实分集与名称，保存真实编号后去重且保留项目内容', () => {
  const project = {...root, episodeNumber: 1, episodeTitle: '第3集'};
  for (const title of ['第3集', '第 3 集', '第三集', '第３集', '第三十集']) {
    assert.equal(episodeLabel({...project, episodeTitle: title}), `第 1 集 · 集名：${title}`);
  }
  assert.equal(episodesForProject([project], project).length, 1);
  assert.equal(project.episodeTitle, '第3集');
  assert.equal(episodeLabel({...project, episodeNumber: 3}), '第 3 集');
  for (const title of ['第1集', '第一集', '第 １ 集']) assert.equal(episodeLabel({...project, episodeTitle: title}), '第 1 集');
  assert.equal(episodeLabel({...project, episodeTitle: '第3集的秘密'}), '第 1 集 · 第3集的秘密');
});

test("暂缺根记录的单项保持可见，不丢失回收站或损坏数据入口", () => {
  assert.deepEqual(groupedProjects([second]).map((project) => project.id), [second.id]);
  assert.deepEqual(episodesForProject([third, second], second).map((project) => project.id), [second.id, third.id]);
});
