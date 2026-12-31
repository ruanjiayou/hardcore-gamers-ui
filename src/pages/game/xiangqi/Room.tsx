import BoardGameRoom from '../board/BoardGameRoom';

/** UI-114：房间页实现在 board/BoardGameRoom，这里只绑定 slug 与读秒开关。 */
export default function Room() {
  return <BoardGameRoom slug="xiangqi" showClock />;
}
