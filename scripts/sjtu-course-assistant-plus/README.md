# SJTU Course Assistant Plus

English | [简体中文](README.zh-CN.md)

Check conflicts, find electives by time slot, and see curriculum requirements and jCourse ratings on SJTU’s course selection pages.

## Installation

[Install from Greasy Fork](https://greasyfork.org/en/scripts/581299) with a userscript manager such as Tampermonkey. During enrollment, the script runs on [Independent Selection](https://i.sjtu.edu.cn/xsxk/zzxkyzb_cxZzxkYzbIndex.html?gnmkdm=N253512&layout=default) and [Recommended Timetable Selection](https://i.sjtu.edu.cn/xsxk/tjxkbkk_cxTjxkBkkIndex.html?gnmkdm=N253519&layout=default).

## Independent selection

- **Find electives by time slot.** Hover over a sidebar timetable slot to reveal the search icon for general-education and public electives. Sections with no detected conflicts appear first, ranked by rating within each group. Results include other campuses, full sections, and conflicts. **去选课** searches by course code without enrolling you.
- **Check conflicts.** Hover over a conflict label to see which courses overlap. The check accounts for class periods and teaching weeks. Missing schedules appear as unknown. You can keep several courses open, hide conflicting sections, or turn off automatic loading in settings.
- **Reuse filters.** The dropdown beside the search box restores the course tab, keyword, and advanced filters and runs the search. **筛选条件** also suggests filters for unmet general-education requirements.

## Curriculum and credits

On the recommended timetable, 必 means required, 限 restricted elective, and 选 elective. Green ✓ means selected, including pending choices. Blue-gray means unselected. These colors apply to courses and do not confirm placement in a specific section.

The recommended course list and the **主修课程** tab in independent selection show module credit gaps. Hover for details. Unlabeled courses may still count toward your curriculum.

- **Official gap** subtracts earned and exempt credits from the module minimum.
- **Projected gap** assumes you pass previous-term courses in progress and secure and pass your selections for the target term. Each code counts once. An asterisk means the estimate includes pending choices. Incomplete or ambiguous records show only the official gap.

**Credit estimates and general-education suggestions are advisory. A zero gap does not establish graduation eligibility. The university’s academic review determines fulfillment.**

## Ratings and AI summaries

[jCourse](https://course.sjtu.plus/) ratings work without AI. The finder may combine matching titles across course codes. Section ratings and summaries require a teacher match. Labels flag fewer than five ratings or a substantial recent shift in scores. If authentication is required, enter your jCourse API key under **设置 → 评价数据**.

**总结评价** summarizes reviews by customizable topics such as attendance, workload, and exams. Under **设置 → LLM 来源**, SJTU Chat uses your [jAccount session](https://chat.sjtu.edu.cn/) in the same browser. DeepSeek requires an API key. For a custom OpenAI Chat Completions provider, supply its endpoint, model ID, and key.

## Privacy and network requests

- **SJTU** (i.sjtu.edu.cn) supplies academic progress and the previous term’s timetable automatically. Disable curriculum labels under **设置 → 课程列表** to stop automatic lookup. General-education suggestions may also check your enrollment roster. Personal academic records are processed in memory only.
- **Course search and reviews.** The finder retrieves public schedules from [Course+](https://geek.sjtu.edu.cn/course-plus/) without sending your timetable. The finder, ratings, and summaries request jCourse data.
- **AI.** Only when you request a summary does the selected provider (chat.sjtu.edu.cn, api.deepseek.com, or your endpoint) receive reviews (up to 12 by default, configurable from 3 to 20), course and instructor details, ratings, semesters, review dates, and summary instructions.
- **Local storage.** Your userscript manager stores settings, API keys, saved filters, the last seen version, and caches. Clearing caches preserves settings and filters.
