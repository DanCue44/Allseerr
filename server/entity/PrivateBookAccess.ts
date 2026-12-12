import Media from '@server/entity/Media';
import { User } from '@server/entity/User';
import { DbAwareColumn } from '@server/utils/DbColumnHelper';
import {
  Entity,
  Index,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';

/**
 * A person who may see a private book: one of the people who requested it
 * before it arrived, or someone whose later request for it was approved,
 * which opens the book instead of downloading it again
 */
@Entity()
@Unique('UNIQUE_PRIVATE_BOOK_ACCESS', ['media', 'user'])
export class PrivateBookAccess {
  @PrimaryGeneratedColumn()
  public id: number;

  @ManyToOne(() => Media, { onDelete: 'CASCADE', nullable: false })
  @Index('IDX_private_book_access_media')
  public media: Media;

  @ManyToOne(() => User, { onDelete: 'CASCADE', nullable: false })
  @Index('IDX_private_book_access_user')
  public user: User;

  @DbAwareColumn({ type: 'datetime', default: () => 'CURRENT_TIMESTAMP' })
  public createdAt: Date;

  constructor(init?: Partial<PrivateBookAccess>) {
    Object.assign(this, init);
  }
}

export default PrivateBookAccess;
