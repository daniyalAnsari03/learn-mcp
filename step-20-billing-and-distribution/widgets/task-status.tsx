import { TaskStatus, type Status, type Started } from "./task-status-view";
import { mount, useWidget } from "./shared";

function Screen() {
  const state = useWidget<Status | Started>("TaskStatus");
  return <TaskStatus {...state} />;
}

mount(<Screen />);
