TEAM_PERMISSIONS = {
    "agents.request_team_template": ("智能体", "申请发布团队模板"),
    "agents.create_team_template": ("智能体", "直接创建团队模板"),
    "agents.edit_template": ("智能体", "编辑团队模板"),
    "agents.delete_template": ("智能体", "申请删除团队模板"),
    "agents.delete_template_direct": ("智能体", "直接删除团队模板"),
    "agents.create_team": ("智能体", "直接创建团队智能体"),
    "agents.share": ("智能体", "申请发布团队智能体"),
    "agents.edit_team": ("智能体", "编辑团队智能体"),
    "agents.delete_team": ("智能体", "申请删除团队智能体"),
    "agents.delete_team_direct": ("智能体", "直接删除团队智能体"),
    "teams.create_team": ("专家团", "直接创建团队专家团"),
    "teams.share": ("专家团", "申请发布团队专家团"),
    "teams.edit_team": ("专家团", "编辑团队专家团"),
    "teams.delete_team": ("专家团", "申请删除团队专家团"),
    "teams.delete_team_direct": ("专家团", "直接删除团队专家团"),
    "skills.share": ("技能库", "共享或取消共享技能"),
    "knowledge.share": ("知识库", "新建团队可用的知识库"),
    "knowledge.edit_team": ("知识库", "编辑团队知识库"),
    "knowledge.delete_team": ("知识库", "申请删除共享知识库"),
    "knowledge.delete_team_direct": ("知识库", "直接删除共享知识库"),
    "knowledge.unshare_team": ("知识库", "申请取消共享知识库"),
}
DIRECT_CREATION_PERMISSIONS = {"agents.create_team_template", "agents.create_team", "teams.create_team"}
DIRECT_TEAM_PERMISSIONS = DIRECT_CREATION_PERMISSIONS | {
    "agents.delete_template_direct", "agents.delete_team_direct", "teams.delete_team_direct", "knowledge.delete_team_direct",
}
REVIEW_PERMISSION = "approvals.review"

RETIRED_DUPLICATE_SHARING_PERMISSIONS = {
    "agents.unshare_template", "agents.unshare_team", "teams.unshare_team",
}
