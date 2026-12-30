import {
  MenuBarExtra,
  openCommandPreferences,
  getPreferenceValues,
  LaunchType,
  launchCommand,
  Icon,
} from "@raycast/api";
import { useCachedPromise } from "@raycast/utils";
import { addDays, format, isBefore } from "date-fns";
import { useEffect, useMemo } from "react";
import removeMarkdown from "remove-markdown";

import { SyncData, Task, getProductivityStats } from "./api";
import MenuBarTask from "./components/MenubarTask";
import { getToday } from "./helpers/dates";
import { groupByDates } from "./helpers/groupBy";
import { heap } from "./helpers/heap-debug";
import { truncateMiddle } from "./helpers/menu-bar";
import { sortByDefault, sortByPriority } from "./helpers/sortBy";
import { getMenuBarResourceTypes } from "./helpers/sync";
import { getTasksForTodayView, getTasksForUpcomingView } from "./helpers/tasks";
import { withTodoistApi } from "./helpers/withTodoistApi";
import useFilterTasks from "./hooks/useFilterData";
import { FocusedTaskState, useFocusedTask } from "./hooks/useFocusedTask";
import useSyncData from "./hooks/useSyncData";

const byPriorityThenDefault = (a: Task, b: Task) => sortByPriority(a, b) || sortByDefault(a, b);

const MENU_BAR_CACHE_KEY = "menu-bar-data";

function MenuBar() {
  const {
    view,
    filter,
    upcomingDays,
    hideMenuBarCount,
    showNextTask,
    taskWidth,
    sortByPriority: sortByPriorityPref,
  } = getPreferenceValues<Preferences.MenuBar>();
  const resourceTypes = getMenuBarResourceTypes(view);
  const { data, setData, isLoading } = useSyncData(true, resourceTypes, MENU_BAR_CACHE_KEY);
  const focus = useFocusedTask({ data, setData });
  const { focusedTask, unfocusTask } = focus;
  heap("menubar:render", { items: data?.items?.length, notesInCache: data?.notes?.length });
  const sorter = sortByPriorityPref ? byPriorityThenDefault : sortByDefault;
  const { data: rawFilterTasks, isLoading: isLoadingFilter } = useFilterTasks(view === "filter" ? filter : "");
  const filterTasks = useMemo(
    () => (rawFilterTasks ? [...rawFilterTasks].sort(sorter) : undefined),
    [rawFilterTasks, sorter],
  );

  const subTasksByParentId = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const item of data?.items ?? []) {
      if (item.parent_id) {
        const list = map.get(item.parent_id);
        if (list) {
          list.push(item);
        } else {
          map.set(item.parent_id, [item]);
        }
      }
    }
    return map;
  }, [data?.items]);

  const rawTasks = useMemo(() => {
    if (view === "filter") {
      return [];
    }

    if (view === "inbox") {
      const inboxProject = data?.projects?.find((p) => p.inbox_project);
      return data?.items.filter((t) => t.project_id === inboxProject?.id) ?? [];
    }

    if (view === "today") {
      return getTasksForTodayView(data?.items ?? [], data?.user?.id ?? "");
    }

    if (upcomingDays && !isNaN(Number(upcomingDays))) {
      return getTasksForUpcomingView(data?.items ?? [], data?.user?.id ?? "").filter((t) => {
        if (!t.due) {
          return false;
        }

        const dateToCompare = addDays(getToday(), Number(upcomingDays));

        return isBefore(new Date(t.due.date), dateToCompare);
      });
    }

    return data?.items.filter((t) => t.due?.date) ?? [];
  }, [data, upcomingDays, view]);

  const tasks = useMemo(() => [...rawTasks].sort(sorter), [rawTasks, sorter]);
  heap("menubar:tasks", { shown: tasks.length, view });

  useEffect(() => {
    if (!focusedTask.id || isLoading || !data?.items) {
      return;
    }

    const isFocusedTaskInItems = data.items.some((t) => t.id === focusedTask.id);

    if (!isFocusedTaskInItems) {
      unfocusTask();
    }
  }, [focusedTask.id, unfocusTask, data?.items, isLoading]);

  const menuBarExtraTitle = useMemo(() => {
    if (focusedTask.id) {
      return removeMarkdown(focusedTask.content);
    }

    if (showNextTask) {
      const taskList = view !== "filter" ? tasks : filterTasks;
      if (taskList && taskList.length > 0) {
        const content = truncateMiddle(taskList[0].content, parseInt(taskWidth ?? "40"));
        return removeMarkdown(content);
      }
    }

    if (hideMenuBarCount) {
      return "";
    }

    if (tasks && !["filter"].includes(view)) {
      return tasks.length > 0 ? tasks.length.toString() : "🎉";
    }

    if (filterTasks) {
      return filterTasks.length > 0 ? filterTasks.length.toString() : "🎉";
    }
  }, [focusedTask, tasks, hideMenuBarCount, filterTasks, view, showNextTask, taskWidth]);

  let taskView = tasks && (
    <UpcomingView tasks={tasks} data={data} setData={setData} focus={focus} subTasksByParentId={subTasksByParentId} />
  );
  if (view === "today") {
    taskView = tasks && (
      <TodayView tasks={tasks} data={data} setData={setData} focus={focus} subTasksByParentId={subTasksByParentId} />
    );
  }
  if (view === "filter") {
    taskView = (
      <FilterView
        tasks={filterTasks || []}
        data={data}
        setData={setData}
        focus={focus}
        subTasksByParentId={subTasksByParentId}
      />
    );
  }
  if (view === "inbox") {
    taskView = (
      <InboxView
        tasks={tasks || []}
        data={data}
        setData={setData}
        focus={focus}
        subTasksByParentId={subTasksByParentId}
      />
    );
  }

  return (
    <MenuBarExtra
      icon={{
        source: { light: "icon.png", dark: "icon@dark.png" },
        tintColor: {
          light: "",
          dark: "#E5E5E5",
          adjustContrast: false,
        },
      }}
      isLoading={isLoading || isLoadingFilter}
      title={menuBarExtraTitle}
    >
      {taskView}

      <MenuBarExtra.Section>
        {focusedTask.id !== "" && (
          <MenuBarExtra.Item icon={Icon.MinusCircle} title="Unfocus the current task" onAction={unfocusTask} />
        )}

        <MenuBarExtra.Item
          title="Inbox"
          icon={Icon.Tray}
          shortcut={{ modifiers: ["cmd"], key: "i" }}
          onAction={() => launchCommand({ name: "home", type: LaunchType.UserInitiated, context: { view: "inbox" } })}
        />

        <MenuBarExtra.Item
          title="Today"
          icon={Icon.Calendar}
          shortcut={{ modifiers: ["cmd"], key: "t" }}
          onAction={() => launchCommand({ name: "home", type: LaunchType.UserInitiated, context: { view: "today" } })}
        />

        <MenuBarExtra.Item
          title="Upcoming"
          icon={Icon.Calendar}
          shortcut={{ modifiers: ["cmd"], key: "u" }}
          onAction={() =>
            launchCommand({ name: "home", type: LaunchType.UserInitiated, context: { view: "upcoming" } })
          }
        />

        <MenuBarExtra.Item
          title="Completed Tasks"
          icon={Icon.CheckCircle}
          shortcut={{ modifiers: ["cmd", "shift"], key: "c" }}
          onAction={() =>
            launchCommand({ name: "home", type: LaunchType.UserInitiated, context: { view: "completed" } })
          }
        />
      </MenuBarExtra.Section>

      <MenuBarExtra.Section>
        <MenuBarExtra.Item
          title="Create Task"
          icon={Icon.Plus}
          shortcut={{ modifiers: ["cmd"], key: "n" }}
          onAction={() => launchCommand({ name: "create-task", type: LaunchType.UserInitiated })}
        />

        <MenuBarExtra.Item
          title="Create Project"
          icon={Icon.PlusCircle}
          shortcut={{ modifiers: ["cmd", "shift"], key: "n" }}
          onAction={() => launchCommand({ name: "create-project", type: LaunchType.UserInitiated })}
        />
      </MenuBarExtra.Section>

      <MenuBarExtra.Section>
        <MenuBarExtra.Item
          title="Configure Command"
          icon={Icon.Gear}
          shortcut={{ modifiers: ["cmd"], key: "," }}
          onAction={openCommandPreferences}
        />
      </MenuBarExtra.Section>
    </MenuBarExtra>
  );
}

type TaskViewProps = {
  tasks: Task[];
  data?: SyncData;
  setData: React.Dispatch<React.SetStateAction<SyncData | undefined>>;
  focus: FocusedTaskState;
  subTasksByParentId: Map<string, Task[]>;
};

const TodayView = ({ tasks, data, setData, focus, subTasksByParentId }: TaskViewProps) => {
  const { data: stats } = useCachedPromise(() => getProductivityStats(), [], { execute: tasks.length === 0 });

  const todayStats = stats?.days_items.find((d) => d.date === format(Date.now(), "yyyy-MM-dd"));
  const completedToday = todayStats?.total_completed ?? 0;

  const sections = useMemo(() => {
    const sortedTasks = [...tasks];
    return groupByDates(sortedTasks);
  }, [tasks]);

  if (tasks.length > 0) {
    return (
      <>
        {sections.map((section, index) => {
          return (
            <MenuBarExtra.Section title={section.name} key={index}>
              {section.tasks.map((task) => (
                <MenuBarTask
                  key={task.id}
                  task={task}
                  data={data}
                  setData={setData}
                  focus={focus}
                  subTasksByParentId={subTasksByParentId}
                />
              ))}
            </MenuBarExtra.Section>
          );
        })}
      </>
    );
  }

  if (completedToday > 0) {
    return (
      <MenuBarExtra.Item
        title={`Congrats! You've completed ${completedToday} ${completedToday === 1 ? "task" : "tasks"} today.`}
        icon="🎉"
      />
    );
  } else {
    return <MenuBarExtra.Item title="No tasks due today." />;
  }
};

const FilterView = ({ tasks, data, setData, focus, subTasksByParentId }: TaskViewProps) => {
  const sections = useMemo(() => {
    const sortedTasks = [...tasks];
    return groupByDates(sortedTasks);
  }, [tasks]);

  if (tasks.length > 0) {
    return (
      <MenuBarExtra.Section title={"Filtered tasks"}>
        {sections.map((section, index) => {
          return (
            <MenuBarExtra.Section title={section.name} key={index}>
              {section.tasks.map((task) => (
                <MenuBarTask
                  key={task.id}
                  task={task}
                  data={data}
                  setData={setData}
                  focus={focus}
                  subTasksByParentId={subTasksByParentId}
                />
              ))}
            </MenuBarExtra.Section>
          );
        })}
      </MenuBarExtra.Section>
    );
  }

  return <MenuBarExtra.Item title="No tasks matching filter." />;
};

const UpcomingView = ({ tasks, data, setData, focus, subTasksByParentId }: TaskViewProps) => {
  const { upcomingDays } = getPreferenceValues<Preferences.MenuBar>();
  const isUpcomingDaysView = upcomingDays !== "" && !isNaN(Number(upcomingDays));

  const sections = useMemo(() => {
    const sortedTasks = [...tasks];
    return groupByDates(sortedTasks);
  }, [tasks]);

  return tasks.length > 0 ? (
    <>
      <MenuBarExtra.Item
        title={isUpcomingDaysView ? `Tasks due before the next ${upcomingDays} days` : "All upcoming tasks"}
      />

      {sections.map((section, index) => {
        return (
          <MenuBarExtra.Section title={section.name} key={index}>
            {section.tasks.map((task) => (
              <MenuBarTask
                key={task.id}
                task={task}
                data={data}
                setData={setData}
                focus={focus}
                subTasksByParentId={subTasksByParentId}
              />
            ))}
          </MenuBarExtra.Section>
        );
      })}
    </>
  ) : (
    <MenuBarExtra.Item title="No upcoming tasks." />
  );
};

const InboxView = ({ tasks, data, setData, focus, subTasksByParentId }: TaskViewProps) => {
  const transformedTasks = useMemo(() => {
    const sortedTasks = [...tasks];
    return sortedTasks;
  }, [tasks]);

  return tasks.length > 0 ? (
    <MenuBarExtra.Section title="Inbox tasks">
      {transformedTasks.map((task) => (
        <MenuBarTask
          key={task.id}
          task={task}
          data={data}
          setData={setData}
          focus={focus}
          subTasksByParentId={subTasksByParentId}
        />
      ))}
    </MenuBarExtra.Section>
  ) : (
    <MenuBarExtra.Item title="No tasks in inbox." />
  );
};

export default withTodoistApi(MenuBar);
